import { setDefaultTimeout } from "bun:test";
import { createHash } from "node:crypto";

import type { LogFieldInput } from "@senly/logger";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { CollectionMethod, EventsEnum } from "@senly/shared";
import { Redis } from "ioredis";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { receiveDarajaCallback } from "@/core/api/routes/payment-intents/index";
import {
	isC2BReceiptSettled,
	receiveDarajaC2BConfirmation,
	recordUnverifiedC2BConfirmation,
} from "@/core/api/routes/providers/daraja-c2b";
import { fixedClock, runWithClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import type { VerifyC2BWithTransactionStatusDeps } from "@/core/payments/c2b-status-verification";
import {
	C2B_STATUS_QUERY_AT_MS,
	FINAL_CHECK_AT_MS,
	reviewUnverifiedC2BReceipt,
	verifyC2BWithTransactionStatus,
} from "@/core/payments/c2b-status-verification";
import {
	isC2BConfirmationConflicting,
	isC2BContradicted,
	issueTransactionStatusQuery,
	isTransactionStatusQueryUnavailable,
	protectC2BConfirmation,
	restoreC2BConfirmation,
} from "@/core/providers/daraja/status-query";
import type { C2BCallbackBody } from "@/core/providers/daraja/types";
import {
	enqueueC2BTransactionStatusVerification,
	receiptVerifyJobId,
} from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import { webhookEndpointCreateRequestSchema } from "@/core/schemas";
import { DEFAULT_DUNNING_CONFIG } from "@/core/subscriptions/retry-policy";
import type { PaymentContext } from "@/core/types/context";
import type {
	C2BTransactionStatusVerificationJobData,
	InternalQueues,
} from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { createPaybillRegistry, NO_CANCEL } from "@/test-support/daraja";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { withEndpointSecret } from "@/test-support/endpoint-secret";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const skip = integrationUnavailableReason();
const SAFARICOM_IP = "196.201.214.200";

describe.skipIf(skip !== null)(
	"C2B confirmations without Pull settle only after a Daraja status Result (real PostgreSQL + Redis)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let redis: TestRedis;
		let raw: Redis;
		let queues: InternalQueues;
		let context: PaymentContext;
		const warn = vi.fn<(message: string, fields?: LogFieldInput) => void>();

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			raw = new Redis({
				host: redis.host,
				port: redis.port,
				lazyConnect: true,
			});
			await raw.connect();
			stubDarajaCollectEnv();
			vi.stubEnv("DARAJA_PULL_NOMINATED_NUMBER", "");
			vi.stubEnv("DARAJA_INITIATOR_NAME", "senly-initiator");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "encrypted-credential");
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-c2b-status-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
			// SAFETY: ioredis Redis implements the IORedisClient subset expected by ioRedisAdapter.
			const redisAdapter = ioRedisAdapter({
				client: raw as never,
				keyPrefix: `c2b-status-${Date.now()}:`,
			});
			context = partialFake<PaymentContext & { requestId: string }>({
				options: {
					version: DEFAULT_VERSION,
					trustedIpHeaders: ["x-real-ip"],
					redis: redisAdapter,
				},
				secret: "c2b-status-instance-secret-0123456789",
				dunning: DEFAULT_DUNNING_CONFIG,
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: queues,
				paymentRegistry: createPaybillRegistry("600000"),
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				requestId: "req_c2b_status",
				logger: {
					info: () => {},
					warn,
					error: () => {},
				},
			});
		}, 120_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			raw?.disconnect();
			await redis?.teardown();
			await kit?.teardown();
		});

		beforeEach(async () => {
			warn.mockClear();
			postedConfirmations.clear();
			await kit.reset();
			await Promise.all(
				Object.values(queues).map((queue) => queue.obliterate({ force: true })),
			);
		});

		let seq = 0;
		const seedOpenInvoice = async (total: number) => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `c2b-status-${Date.now()}-${seq}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			await kit.pool.query(
				`update invoices
				   set status = 'OPEN', subtotal = $1, total = $1, amount_due = $1,
				       finalized_at = now(), updated_at = now(),
				       number = 'INV-' || upper(right(replace(id::text, '-', ''), 12))
				 where id = $2`,
				[total, stripPrefix(invoice.id)],
			);
			const { rows } = await kit.pool.query<{ number: string }>(
				"select number from invoices where id = $1",
				[stripPrefix(invoice.id)],
			);
			return { id: stripPrefix(invoice.id), number: rows[0]!.number };
		};

		const postedConfirmations = new Map<string, C2BCallbackBody>();

		const statusResult = (
			originator: string,
			transId: string,
			fields: { status?: string; shillings?: string; resultCode?: number },
		) => ({
			Result: {
				ConversationID: `AG_${originator}`,
				OriginatorConversationID: originator,
				ResultCode: fields.resultCode ?? 0,
				ResultDesc: "The service request is processed successfully.",
				ResultType: 0,
				TransactionID: transId,
				ResultParameters: {
					ResultParameter: [
						{ Key: "ReceiptNo", Value: transId },
						{ Key: "TransactionStatus", Value: fields.status ?? "Completed" },
						{ Key: "Amount", Value: fields.shillings ?? "50" },
						{ Key: "CreditPartyName", Value: "600000 - Senly Test Ltd" },
						{ Key: "DebitPartyName", Value: "254700000001 - Wanjiru" },
					],
				},
			},
		});

		type CallbackEndpoint =
			| ReturnType<typeof receiveDarajaC2BConfirmation>
			| ReturnType<typeof receiveDarajaCallback>;
		type StatusResultBody = ReturnType<typeof statusResult>;
		type CallbackBody = C2BCallbackBody | StatusResultBody;

		const callRoute = async (
			endpoint: CallbackEndpoint,
			path: string,
			body: CallbackBody,
		) => {
			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			const direct = endpoint as DirectEndpoint;
			const response = await direct({
				context,
				request: new Request(`https://merchant.example.com${path}`, {
					method: "POST",
					headers: { "x-real-ip": SAFARICOM_IP },
					body: JSON.stringify(body),
				}),
			});
			if (!(response instanceof Response)) {
				throw new Error("the callback route answers with a Response");
			}
			return response.json();
		};

		const confirmPaybill = (
			transId: string,
			billRef: string,
			shillings: number,
		) => {
			const body: C2BCallbackBody = {
				TransactionType: "Pay Bill",
				TransID: transId,
				TransTime: "20261105120000",
				TransAmount: String(shillings),
				BusinessShortCode: "600000",
				BillRefNumber: billRef,
				InvoiceNumber: "",
				OrgAccountBalance: "",
				ThirdPartyTransID: "",
				MSISDN: "254700000001",
				FirstName: "Wanjiru",
				MiddleName: "",
				LastName: "",
			};
			if (!postedConfirmations.has(transId)) {
				postedConfirmations.set(transId, body);
			}
			return callRoute(
				receiveDarajaC2BConfirmation(),
				"/providers/daraja/c2b/confirmation",
				body,
			);
		};

		const deliverResult = (body: StatusResultBody) =>
			callRoute(receiveDarajaCallback(), "/payment_intents/callback", body);

		const queuedVerification = async (
			transId: string,
		): Promise<C2BTransactionStatusVerificationJobData> => {
			const receipt =
				await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
					"DARAJA",
					"mpesa",
					transId,
				);
			expect(receipt).not.toBeNull();
			expect(receipt!.id).not.toBe(transId);
			const job = await queues.payment.getJob(receiptVerifyJobId(receipt!.id));
			expect(job?.data.type).toBe("receipt_verify");
			if (job?.data.type !== "receipt_verify") {
				throw new Error("expected receipt_verify job");
			}
			expect(job.data.data.receipt_id).toBe(receipt!.id);
			const rawBody = postedConfirmations.get(transId);
			expect(rawBody).toBeDefined();
			return {
				transaction_id: transId,
				attempt: job.data.data.attempt ?? 1,
				confirmation: protectC2BConfirmation(rawBody!, context.secret),
			};
		};

		const verify = (
			job: C2BTransactionStatusVerificationJobData,
			query: (transactionId: string) => Promise<string>,
			observed?: {
				delays: number[];
				attempts?: number[];
				jobs?: C2BTransactionStatusVerificationJobData[];
				logger: VerifyC2BWithTransactionStatusDeps["logger"];
			},
		) =>
			verifyC2BWithTransactionStatus(job, {
				isSettled: (transactionId) =>
					isC2BReceiptSettled(kit.internalAdapter, transactionId),
				isContradicted: (transactionId) =>
					isC2BContradicted(context.options.redis, transactionId),
				isConflicting: (transactionId) =>
					isC2BConfirmationConflicting(
						context.options.redis,
						kit.internalAdapter,
						transactionId,
					),
				query: (data) =>
					issueTransactionStatusQuery(
						{
							transactionStatusQuery: async (request) => ({
								OriginatorConversationID: await query(
									request.transaction_id ?? "",
								),
								ConversationID: "AG_ack",
								ResponseCode: "0",
								ResponseDescription: "Accept the service request successfully.",
							}),
						},
						context.options.redis,
						{ transaction_id: data.transaction_id },
						{ ...NO_CANCEL, c2bConfirmation: data.confirmation },
					),
				reschedule: (data, delay) => {
					observed?.delays.push(delay);
					observed?.attempts?.push(data.attempt);
					observed?.jobs?.push(data);
					return enqueueC2BTransactionStatusVerification(queues, data, {
						delay,
					});
				},
				isUnavailable: isTransactionStatusQueryUnavailable,
				storeUnverified: (data, reason) =>
					recordUnverifiedC2BConfirmation(
						// SAFETY: recordUnverifiedC2BConfirmation only reads ctx.context.
						{ context } as never,
						restoreC2BConfirmation(
							data.confirmation,
							context.secret,
							context.logger,
						),
						reason,
					),
				review: (data) =>
					reviewUnverifiedC2BReceipt(kit.internalAdapter, data.transaction_id),
				logger: observed?.logger,
			});

		const settled = async (invoiceId: string) => {
			const { rows } = await kit.pool.query<{
				status: string;
				receipts: number;
				transactions: number;
			}>(
				`select
				   (select status from invoices where id = $1) as status,
				   (select count(*)::int from payment_receipts) as receipts,
				   (select count(*)::int from transactions) as transactions`,
				[invoiceId],
			);
			return rows[0]!;
		};

		const receiptStatus = async (transId: string) => {
			const { rows } = await kit.pool.query<{
				status: string;
				review_reason: string | null;
			}>(
				"select status, review_reason from payment_receipts where provider_transaction_id = $1",
				[transId],
			);
			return rows[0] ?? null;
		};

		test("a KES 1,500 paybill confirmation is DETECTED at once and SETTLED only after Daraja's Transaction Status reports it Completed", async () => {
			const invoice = await seedOpenInvoice(150_000);
			await confirmPaybill("QKSTATUS01", invoice.number, 1_500);
			const before = {
				...(await settled(invoice.id)),
				receipt: await receiptStatus("QKSTATUS01"),
			};
			const job = await queuedVerification("QKSTATUS01");

			const queried: string[] = [];
			const outcome = await verify(job, async (transactionId) => {
				queried.push(transactionId);
				return "oc_status_01";
			});
			const afterCheckSent = await receiptStatus("QKSTATUS01");
			const result = statusResult("oc_status_01", "QKSTATUS01", {
				shillings: "1500",
			});
			await deliverResult(result);
			await deliverResult(result);
			const next = await verify(
				{ ...job, attempt: 1 },
				async () => "oc_unused",
			);

			expect({
				before,
				outcome,
				queried,
				afterCheckSent,
				after: {
					...(await settled(invoice.id)),
					receipt: await receiptStatus("QKSTATUS01"),
				},
				next,
			}).toEqual({
				before: {
					status: "OPEN",
					receipts: 1,
					transactions: 0,
					receipt: { status: "DETECTED", review_reason: null },
				},
				outcome: "rescheduled",
				queried: ["QKSTATUS01"],
				afterCheckSent: { status: "DETECTED", review_reason: null },
				after: {
					status: "PAID",
					receipts: 1,
					transactions: 1,
					receipt: { status: "SETTLED", review_reason: null },
				},
				next: "settled",
			});
		});

		test("a forged confirmation that Daraja does not report Completed for this paybill never pays", async () => {
			const invoice = await seedOpenInvoice(5_000);
			await confirmPaybill("QKFORGED02", invoice.number, 50);
			const job = await queuedVerification("QKFORGED02");
			let n = 0;
			const query = async () => `oc_forged_${(n += 1)}`;

			await verify(job, query);
			await deliverResult(
				statusResult("oc_forged_1", "QKFORGED02", { resultCode: 2032 }),
			);
			await verify({ ...job, attempt: 1 }, query);
			await deliverResult(
				statusResult("oc_forged_2", "QKFORGED02", { status: "Declined" }),
			);
			await verify({ ...job, attempt: 2 }, query);
			await deliverResult(statusResult("oc_forged_3", "QKOTHER003", {}));
			await deliverResult(statusResult("oc_never_sent", "QKFORGED02", {}));

			expect({
				...(await settled(invoice.id)),
				receipt: await receiptStatus("QKFORGED02"),
			}).toEqual({
				status: "OPEN",
				receipts: 1,
				transactions: 0,
				receipt: { status: "DETECTED", review_reason: null },
			});
		});

		test("a confirmation whose amount Daraja contradicts is recorded at Daraja's amount without paying the invoice", async () => {
			const invoice = await seedOpenInvoice(5_000);
			await confirmPaybill("QKAMOUNT04", invoice.number, 50);
			const job = await queuedVerification("QKAMOUNT04");

			await verify(job, async () => "oc_amount_04");
			await deliverResult(
				statusResult("oc_amount_04", "QKAMOUNT04", { shillings: "1" }),
			);

			const { rows: receipts } = await kit.pool.query(
				"select amount, matched_invoice_id from payment_receipts",
			);
			expect({ invoice: (await settled(invoice.id)).status, receipts }).toEqual(
				{
					invoice: "OPEN",
					receipts: [{ amount: 100, matched_invoice_id: invoice.id }],
				},
			);
		});

		const unverifiedReceipts = async () => {
			const { rows } = await kit.pool.query(
				`select provider_transaction_id, amount, matched_invoice_id,
				        raw->'verification' as verification
				   from payment_receipts`,
			);
			return rows;
		};

		test("a paybill confirmation with no Pull and no status initiator is kept as an unverified receipt, pays nothing, and moves to review when its review job runs", async () => {
			vi.stubEnv("DARAJA_INITIATOR_NAME", "");
			const invoice = await seedOpenInvoice(5_000);

			const response = await confirmPaybill("QKNOCRED06", invoice.number, 50);
			vi.stubEnv("DARAJA_INITIATOR_NAME", "senly-initiator");
			const storedReceipt =
				await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
					"DARAJA",
					"mpesa",
					"QKNOCRED06",
				);
			expect(storedReceipt).not.toBeNull();
			expect(storedReceipt!.id).not.toBe("QKNOCRED06");
			const reviewJob = await queues.payment.getJob(
				receiptVerifyJobId(storedReceipt!.id),
			);
			expect(reviewJob?.data.type).toBe("receipt_verify");
			const reviewAttempt =
				reviewJob?.data.type === "receipt_verify"
					? reviewJob.data.data.attempt
					: undefined;
			expect(reviewAttempt).toBe(C2B_STATUS_QUERY_AT_MS.length);
			const reviewOutcome = await verify(
				{
					transaction_id: "QKNOCRED06",
					attempt: C2B_STATUS_QUERY_AT_MS.length,
					confirmation: protectC2BConfirmation(
						postedConfirmations.get("QKNOCRED06")!,
						context.secret,
					),
				},
				async () => "oc_unused",
			);

			expect({
				response,
				queued: Boolean(
					await queues.payment.getJob("c2b-status-verify-QKNOCRED06-0"),
				),
				invoice: (await settled(invoice.id)).status,
				transactions: (await settled(invoice.id)).transactions,
				receipts: await unverifiedReceipts(),
				warned: warn.mock.calls.map(([, fields]) => fields?.code),
				reviewDelay: reviewJob?.opts.delay,
				reviewOutcome,
				receipt: await receiptStatus("QKNOCRED06"),
			}).toEqual({
				response: { ResultCode: 0, ResultDesc: "Accepted" },
				queued: false,
				invoice: "OPEN",
				transactions: 0,
				receipts: [
					{
						provider_transaction_id: "QKNOCRED06",
						amount: 5_000,
						matched_invoice_id: null,
						verification: {
							status: "unverified",
							code: "DARAJA_C2B_VERIFICATION_UNAVAILABLE",
							reason: "verification_unavailable",
						},
					},
				],
				warned: ["DARAJA_C2B_VERIFICATION_UNAVAILABLE"],
				reviewDelay: FINAL_CHECK_AT_MS,
				reviewOutcome: "unsettled",
				receipt: { status: "NEEDS_REVIEW", review_reason: "unverified" },
			});
		});

		test("a receipt still unverified when its 20-hour schedule ends moves to NEEDS_REVIEW as unverified, and a late Result pays nothing", async () => {
			const invoice = await seedOpenInvoice(5_000);
			await confirmPaybill("QKSILENT07", invoice.number, 50);
			const job = await queuedVerification("QKSILENT07");
			const delays: number[] = [];
			const observed = {
				delays,
				logger: { warn: vi.fn(), error: vi.fn() },
			};
			const originators: string[] = [];
			const query = async () => {
				originators.push(`oc_silent_${originators.length}`);
				if (originators.length === 2) throw new Error("Daraja timed out");
				return originators.at(-1)!;
			};

			const outcomes = [];
			for (let attempt = 0; attempt <= 8; attempt++) {
				outcomes.push(await verify({ ...job, attempt }, query, observed));
			}
			const beforeLateResult = {
				invoice: (await settled(invoice.id)).status,
				receipts: await unverifiedReceipts(),
			};
			await deliverResult(statusResult(originators.at(-1)!, "QKSILENT07", {}));

			expect({
				outcomes,
				delays: observed.delays,
				queries: originators.length,
				warnCodes: observed.logger.warn.mock.calls.flatMap(([, fields]) =>
					fields?.code ? [fields.code] : [],
				),
				finalError: observed.logger.error.mock.calls.map(([, fields]) => ({
					code: fields?.code,
					transactionId: fields?.transactionId,
					billRefNumber: fields?.billRefNumber,
				})),
				beforeLateResult,
				afterLateResult: await settled(invoice.id),
				receipt: await receiptStatus("QKSILENT07"),
				matchedAfter: (await unverifiedReceipts()).map(
					(receipt) => receipt.matched_invoice_id,
				),
				afterEnd: await verify({ ...job, attempt: 9 }, query, observed),
			}).toEqual({
				outcomes: [
					"rescheduled",
					"rescheduled",
					"rescheduled",
					"rescheduled",
					"stored_unverified",
					"rescheduled",
					"rescheduled",
					"rescheduled",
					"unsettled",
				],
				delays: [
					30_000, 120_000, 600_000, 600_000, 2_250_000, 18_000_000, 50_400_000,
					600_000,
				],
				queries: 8,
				warnCodes: ["DARAJA_C2B_VERIFICATION_UNAVAILABLE"],
				finalError: [
					{
						code: "DARAJA_C2B_VERIFICATION_UNAVAILABLE",
						transactionId: "QKSILENT07",
						billRefNumber: invoice.number,
					},
				],
				beforeLateResult: {
					invoice: "OPEN",
					receipts: [
						{
							provider_transaction_id: "QKSILENT07",
							amount: 5_000,
							matched_invoice_id: null,
							verification: {
								status: "unverified",
								code: "DARAJA_C2B_VERIFICATION_UNAVAILABLE",
								reason: "no_transaction_status_result",
							},
						},
					],
				},
				afterLateResult: { status: "OPEN", receipts: 1, transactions: 0 },
				receipt: { status: "NEEDS_REVIEW", review_reason: "unverified" },
				matchedAfter: [null],
				afterEnd: "unsettled",
			});
		});

		test("inconclusive Transaction Status checks keep the receipt DETECTED and never settle it", async () => {
			const invoice = await seedOpenInvoice(150_000);
			await confirmPaybill("QKUNSURE21", invoice.number, 1_500);
			const delays: number[] = [];
			const jobs: C2BTransactionStatusVerificationJobData[] = [];
			const observed = {
				delays,
				jobs,
				logger: { warn: vi.fn(), error: vi.fn() },
			};

			let job = await queuedVerification("QKUNSURE21");
			const outcomes = [];
			for (const n of [1, 2, 3]) {
				outcomes.push(
					await verify(job, async () => `oc_unsure_${n}`, observed),
				);
				await deliverResult(
					statusResult(`oc_unsure_${n}`, "QKUNSURE21", { resultCode: 2001 }),
				);
				job = observed.jobs.at(-1)!;
			}

			expect({
				outcomes,
				failedChecks: job.checks?.failed_checks,
				unavailableChecks: job.checks?.unavailable_checks,
				...(await settled(invoice.id)),
				receipt: await receiptStatus("QKUNSURE21"),
			}).toEqual({
				outcomes: ["rescheduled", "rescheduled", "rescheduled"],
				failedChecks: 3,
				unavailableChecks: 0,
				status: "OPEN",
				receipts: 1,
				transactions: 0,
				receipt: { status: "DETECTED", review_reason: null },
			});
		});

		test("30 minutes of consecutive unavailable checks after an accepted check raise one alert, and the schedule still ends in review", async () => {
			const invoice = await seedOpenInvoice(150_000);
			await confirmPaybill("QKOUTAGE20", invoice.number, 1_500);
			const delays: number[] = [];
			const jobs: C2BTransactionStatusVerificationJobData[] = [];
			const observed = {
				delays,
				jobs,
				logger: { warn: vi.fn(), error: vi.fn() },
			};
			let reachable = true;
			const query = async (): Promise<string> => {
				if (reachable) return "oc_outage_20";
				throw new TypeError("fetch failed");
			};
			const startedAt = Date.parse("2026-11-24T10:00:00.000Z");
			const at = (offsetMs: number) =>
				fixedClock("clock_outage", new Date(startedAt + offsetMs));

			let job = await queuedVerification("QKOUTAGE20");
			const outcomes = [];
			const alertsAt: number[] = [];
			const alerts = () =>
				observed.logger.error.mock.calls.flatMap(([, fields]) =>
					fields?.code === "PAYMENT_NETWORK_CHECKS_UNAVAILABLE" ? [fields] : [],
				);
			for (const minutes of [0, 5, 34, 35, 36]) {
				reachable = minutes === 0;
				outcomes.push(
					await runWithClock(at(minutes * 60_000), () =>
						verify(job, query, observed),
					),
				);
				if (alerts().length > alertsAt.length) alertsAt.push(minutes);
				job = observed.jobs.at(-1)!;
			}
			const beforeEnd = {
				attempt: job.attempt,
				checks: job.checks,
				receipt: await receiptStatus("QKOUTAGE20"),
			};
			const atEnd = await runWithClock(at(FINAL_CHECK_AT_MS), () =>
				verify(job, query, observed),
			);

			expect({
				outcomes,
				delays: observed.delays,
				alertsAt,
				alerts: alerts(),
				beforeEnd,
				atEnd,
				invoice: (await settled(invoice.id)).status,
				receipt: await receiptStatus("QKOUTAGE20"),
			}).toEqual({
				outcomes: [
					"rescheduled",
					"unavailable",
					"unavailable",
					"unavailable",
					"unavailable",
				],
				delays: [120_000, 60_000, 60_000, 60_000, 60_000],
				alertsAt: [35],
				alerts: [
					{
						code: "PAYMENT_NETWORK_CHECKS_UNAVAILABLE",
						source: "transaction_status",
						transactionId: "QKOUTAGE20",
						unavailableChecks: 3,
						since: "2026-11-24T10:05:00.000Z",
					},
				],
				beforeEnd: {
					attempt: 2,
					checks: {
						first_checked_at: startedAt,
						failed_checks: 1,
						unavailable_checks: 4,
						unavailable_since: startedAt + 5 * 60_000,
						unavailable_alerted: true,
					},
					receipt: { status: "DETECTED", review_reason: null },
				},
				atEnd: "unsettled",
				invoice: "OPEN",
				receipt: { status: "NEEDS_REVIEW", review_reason: "unverified" },
			});
		});

		test("no webhook delivery row is visible before the settle transaction commits", async () => {
			const invoice = await seedOpenInvoice(150_000);
			await kit.internalAdapter.createWebhookEndpoint(
				withEndpointSecret(
					webhookEndpointCreateRequestSchema.parse({
						url: "https://hooks.example.com/settle",
						enabled_events: [
							EventsEnum.PAYMENT_INTENT_SUCCEEDED,
							EventsEnum.INVOICE_PAID,
						],
						api_version: DEFAULT_VERSION,
					}),
					"c2b-status-instance-secret-0123456789",
				),
			);
			const committedDeliveries = async () => {
				const { rows } = await kit.pool.query<{ n: number }>(
					"select count(*)::int as n from webhook_deliveries",
				);
				return rows[0]!.n;
			};

			await confirmPaybill("QKHOOKS022", invoice.number, 1_500);
			const whileDetected = await committedDeliveries();
			await verify(
				await queuedVerification("QKHOOKS022"),
				async () => "oc_hooks_22",
			);

			const insideSettle: number[] = [];
			const original = context.internalAdapter;
			const createEvent: typeof original.createEvent = async (event) => {
				const created = await original.createEvent(event);
				insideSettle.push(await committedDeliveries());
				return created;
			};
			context.internalAdapter = { ...original, createEvent };
			try {
				await deliverResult(
					statusResult("oc_hooks_22", "QKHOOKS022", { shillings: "1500" }),
				);
			} finally {
				context.internalAdapter = original;
			}

			expect({
				whileDetected,
				eventsInsideSettle: insideSettle.length > 0,
				visibleInsideSettle: insideSettle.filter((n) => n > 0),
				afterCommit: await committedDeliveries(),
				receipt: await receiptStatus("QKHOOKS022"),
			}).toEqual({
				whileDetected: 0,
				eventsInsideSettle: true,
				visibleInsideSettle: [],
				afterCommit: 2,
				receipt: { status: "SETTLED", review_reason: null },
			});
		});

		test.each([
			{ case: "with", initiator: "senly-initiator", transId: "QKDEVENV23" },
			{ case: "without", initiator: "", transId: "QKDEVENV24" },
		])(
			"NODE_ENV=development $case a status initiator keeps a paybill confirmation DETECTED until a server check",
			async ({ initiator, transId }) => {
				const nodeEnv = process.env.NODE_ENV;
				vi.stubEnv("NODE_ENV", "development");
				vi.stubEnv("DARAJA_INITIATOR_NAME", initiator);
				try {
					const invoice = await seedOpenInvoice(150_000);
					await confirmPaybill(transId, invoice.number, 1_500);
					expect({
						...(await settled(invoice.id)),
						receipt: await receiptStatus(transId),
					}).toEqual({
						status: "OPEN",
						receipts: 1,
						transactions: 0,
						receipt: { status: "DETECTED", review_reason: null },
					});
				} finally {
					vi.stubEnv("NODE_ENV", nodeEnv);
					vi.stubEnv("DARAJA_INITIATOR_NAME", "senly-initiator");
				}
			},
		);

		test.each([
			{
				case: "names no invoice",
				billRef: "INV-NOSUCH",
				shillings: "50",
				paid: false,
			},
			{
				case: "pays another amount",
				billRef: "",
				shillings: "70",
				paid: true,
			},
		])(
			"a late Completed Result that $case settles the stored unverified receipt at Daraja's amount",
			async ({ billRef, shillings, paid }) => {
				const invoice = await seedOpenInvoice(5_000);
				const transId = billRef ? "QKLATEUN08" : "QKLATEAM09";
				await confirmPaybill(transId, billRef || invoice.number, 40);
				const job = await queuedVerification(transId);
				const originators: string[] = [];
				const query = async () => {
					originators.push(`oc_late_${transId}_${originators.length}`);
					return originators.at(-1)!;
				};
				for (let attempt = 0; attempt <= 4; attempt++) {
					await verify({ ...job, attempt }, query);
				}

				await deliverResult(
					statusResult(originators.at(-1)!, transId, { shillings }),
				);

				expect({
					invoice: (await settled(invoice.id)).status,
					receipts: await unverifiedReceipts(),
					next: await verify({ ...job, attempt: 5 }, query),
				}).toEqual({
					invoice: paid ? "PAID" : "OPEN",
					receipts: [
						{
							provider_transaction_id: transId,
							amount: Number(shillings) * 100,
							matched_invoice_id: paid ? invoice.id : null,
							verification: null,
						},
					],
					next: "settled",
				});
			},
		);

		test("a late Completed Result that pays the invoice records the stored unverified receipt at Daraja's amount", async () => {
			const invoice = await seedOpenInvoice(5_000);
			await confirmPaybill("QKLATEPD10", invoice.number, 40);
			const job = await queuedVerification("QKLATEPD10");
			const originators: string[] = [];
			const query = async () => {
				originators.push(`oc_latepd_${originators.length}`);
				return originators.at(-1)!;
			};
			for (let attempt = 0; attempt <= 4; attempt++) {
				await verify({ ...job, attempt }, query);
			}

			await deliverResult(
				statusResult(originators.at(-1)!, "QKLATEPD10", { shillings: "50" }),
			);

			expect({
				invoice: (await settled(invoice.id)).status,
				receipts: await unverifiedReceipts(),
				next: await verify({ ...job, attempt: 5 }, query),
			}).toEqual({
				invoice: "PAID",
				receipts: [
					{
						provider_transaction_id: "QKLATEPD10",
						amount: 5_000,
						matched_invoice_id: invoice.id,
						verification: null,
					},
				],
				next: "settled",
			});
		});

		const payerColumns = async (transId: string) => {
			const { rows } = await kit.pool.query(
				`select payer_phone_number, normalized_payer_phone_number,
				        payer_first_name, payer_last_name
				   from payment_receipts where provider_transaction_id = $1`,
				[transId],
			);
			return rows[0];
		};

		const storeUnverifiedThenRewritePayer = async (transId: string) => {
			const invoice = await seedOpenInvoice(5_000);
			await confirmPaybill(transId, invoice.number, 50);
			const job = await queuedVerification(transId);
			const originators: string[] = [];
			const query = async () => {
				originators.push(`oc_payer_${transId}_${originators.length}`);
				return originators.at(-1)!;
			};
			for (let attempt = 0; attempt <= 4; attempt++) {
				await verify({ ...job, attempt }, query);
			}
			await kit.pool.query(
				`update payment_receipts
				    set payer_phone_number = '254711999888',
				        normalized_payer_phone_number = '254711999888',
				        payer_first_name = 'Forger', payer_last_name = 'Impostor'
				  where provider_transaction_id = $1`,
				[transId],
			);
			return { invoice, originator: originators.at(-1)! };
		};

		test("a late Completed Result replaces the payer phone and names stored with the unverified receipt by the confirmed ones", async () => {
			const { invoice, originator } =
				await storeUnverifiedThenRewritePayer("QKPAYER016");

			await deliverResult(statusResult(originator, "QKPAYER016", {}));

			expect({
				invoice: (await settled(invoice.id)).status,
				payer: await payerColumns("QKPAYER016"),
			}).toEqual({
				invoice: "PAID",
				payer: {
					payer_phone_number: "254700000001",
					normalized_payer_phone_number: "254700000001",
					payer_first_name: null,
					payer_last_name: null,
				},
			});
		});

		test("a Result whose DebitPartyName differs from the confirmation MSISDN never confirms the receipt", async () => {
			const invoice = await seedOpenInvoice(5_000);
			await confirmPaybill("QKPAYER017", invoice.number, 50);
			const job = await queuedVerification("QKPAYER017");
			await verify(job, async () => "oc_payer_17");
			const result = statusResult("oc_payer_17", "QKPAYER017", {});
			const parameters = result.Result.ResultParameters.ResultParameter;
			parameters.find((item) => item.Key === "DebitPartyName")!.Value =
				"254711999888 - Impostor";

			await deliverResult(result);

			expect({
				invoice: (await settled(invoice.id)).status,
				transactions: (await settled(invoice.id)).transactions,
				receipts: (await unverifiedReceipts()).map((r) => r.verification),
				receipt: await receiptStatus("QKPAYER017"),
			}).toEqual({
				invoice: "OPEN",
				transactions: 0,
				receipts: [
					{
						status: "unverified",
						code: "DARAJA_C2B_VERIFICATION_UNAVAILABLE",
						reason: "no_transaction_status_result",
					},
				],
				receipt: { status: "DETECTED", review_reason: null },
			});
		});

		const HASHED_PAYER = createHash("sha256")
			.update("254700000001")
			.digest("hex");

		const confirmHashedPaybill = async (
			transId: string,
			debitParty: string,
		) => {
			const invoice = await seedOpenInvoice(5_000);
			const body: C2BCallbackBody = {
				TransactionType: "Pay Bill",
				TransID: transId,
				TransTime: "20261105120000",
				TransAmount: "50",
				BusinessShortCode: "600000",
				BillRefNumber: "NO-SUCH-REF",
				InvoiceNumber: "",
				OrgAccountBalance: "",
				ThirdPartyTransID: "",
				MSISDN: HASHED_PAYER,
				FirstName: "",
				MiddleName: "",
				LastName: "",
			};
			if (!postedConfirmations.has(transId)) {
				postedConfirmations.set(transId, body);
			}
			await callRoute(
				receiveDarajaC2BConfirmation(),
				"/providers/daraja/c2b/confirmation",
				body,
			);
			const job = await queuedVerification(transId);
			await verify(job, async () => `oc_${transId}`);
			const result = statusResult(`oc_${transId}`, transId, {});
			result.Result.ResultParameters.ResultParameter.find(
				(item) => item.Key === "DebitPartyName",
			)!.Value = debitParty;
			await deliverResult(result);
			return invoice;
		};

		test("a hashed-MSISDN receipt confirmed with the matching full DebitPartyName number stores that number as the normalized payer", async () => {
			await confirmHashedPaybill("QKHASHCF01", "254700000001 - Wanjiru");

			expect(await payerColumns("QKHASHCF01")).toMatchObject({
				payer_phone_number: HASHED_PAYER,
				normalized_payer_phone_number: "254700000001",
			});
		});

		test.each([
			{
				case: "hashes differently",
				transId: "QKHASHCF02",
				party: "254711999888 - Impostor",
			},
			{
				case: "is masked",
				transId: "QKHASHCF03",
				party: "2547***001 - Wanjiru",
			},
			{
				case: "is a shortcode",
				transId: "QKHASHCF04",
				party: "600310 - Safaricom",
			},
		])(
			"a hashed-MSISDN receipt whose DebitPartyName $case is confirmed without a normalized payer number",
			async ({ transId, party }) => {
				await confirmHashedPaybill(transId, party);

				expect(await payerColumns(transId)).toMatchObject({
					payer_phone_number: HASHED_PAYER,
					normalized_payer_phone_number: null,
				});
			},
		);

		const contradictedReceipt = (transId: string) => ({
			provider_transaction_id: transId,
			amount: 5_000,
			matched_invoice_id: null,
			verification: {
				status: "unverified",
				code: "DARAJA_C2B_VERIFICATION_UNAVAILABLE",
				reason: "contradicted_by_transaction_status",
			},
		});

		test.each([
			{ case: "ResultCode 2032", transId: "QKCONTRA11", resultCode: 2032 },
			{ case: "status Declined", transId: "QKCONTRA12", status: "Declined" },
			{ case: "another receipt", transId: "QKCONTRA13", receipt: "QKOTHER013" },
		])(
			"a Result with $case stops the queries and stores the receipt at 22.5 minutes as contradicted",
			async ({ transId, resultCode, status, receipt }) => {
				const invoice = await seedOpenInvoice(5_000);
				await confirmPaybill(transId, invoice.number, 50);
				const job = await queuedVerification(transId);
				const delays: number[] = [];
				const attempts: number[] = [];
				const observed = {
					delays,
					attempts,
					logger: { warn: vi.fn(), error: vi.fn() },
				};
				const originators: string[] = [];
				const query = async () => {
					originators.push(`oc_contra_${transId}_${originators.length}`);
					return originators.at(-1)!;
				};

				const outcomes = [await verify(job, query, observed)];
				await deliverResult(
					statusResult(originators[0]!, receipt ?? transId, {
						resultCode,
						status,
					}),
				);
				for (const attempt of [1, 4]) {
					outcomes.push(await verify({ ...job, attempt }, query, observed));
				}

				expect({
					outcomes,
					delays: observed.delays,
					attempts: observed.attempts,
					queries: originators.length,
					invoice: (await settled(invoice.id)).status,
					receipts: await unverifiedReceipts(),
					errors: observed.logger.error.mock.calls.length,
				}).toEqual({
					outcomes: ["rescheduled", "rescheduled", "contradicted"],
					delays: [120_000, 1_320_000],
					attempts: [2, 4],
					queries: 1,
					invoice: "OPEN",
					receipts: [contradictedReceipt(transId)],
					errors: 0,
				});
			},
		);

		test("a contradicting Result after the 22.5-minute store relabels the receipt as contradicted and stops the queries", async () => {
			const invoice = await seedOpenInvoice(5_000);
			await confirmPaybill("QKCONTRA14", invoice.number, 50);
			const job = await queuedVerification("QKCONTRA14");
			const delays: number[] = [];
			const attempts: number[] = [];
			const observed = {
				delays,
				attempts,
				logger: { warn: vi.fn(), error: vi.fn() },
			};
			const originators: string[] = [];
			const query = async () => {
				originators.push(`oc_contra14_${originators.length}`);
				return originators.at(-1)!;
			};
			for (let attempt = 0; attempt <= 4; attempt++) {
				await verify({ ...job, attempt }, query, observed);
			}

			await deliverResult(
				statusResult(originators.at(-1)!, "QKCONTRA14", { status: "Declined" }),
			);

			expect({
				outcome: await verify({ ...job, attempt: 5 }, query, observed),
				attempts: observed.attempts,
				queries: originators.length,
				receipts: await unverifiedReceipts(),
			}).toEqual({
				outcome: "contradicted",
				attempts: [1, 2, 3, 4, 5],
				queries: 5,
				receipts: [contradictedReceipt("QKCONTRA14")],
			});
		});

		test("a Result that reports an initiator error keeps the queries running", async () => {
			const invoice = await seedOpenInvoice(5_000);
			await confirmPaybill("QKINITER15", invoice.number, 50);
			const job = await queuedVerification("QKINITER15");
			const originators: string[] = [];
			const query = async () => {
				originators.push(`oc_initer_${originators.length}`);
				return originators.at(-1)!;
			};

			await verify(job, query);
			await deliverResult(
				statusResult(originators[0]!, "QKINITER15", { resultCode: 2001 }),
			);

			expect({
				next: await verify({ ...job, attempt: 1 }, query),
				queries: originators.length,
			}).toEqual({ next: "rescheduled", queries: 2 });
		});
	},
);

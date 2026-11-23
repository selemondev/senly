import { createHash } from "node:crypto";

import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { CollectionMethod, PaymentProviders } from "@senly/shared";
import { Redis } from "ioredis";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
	setDefaultTimeout,
} from "vitest";

import { receiveDarajaCallback } from "@/core/api/routes/payment-intents/index";
import {
	isC2BReceiptSettled,
	receiveDarajaC2BConfirmation,
	recordUnverifiedC2BConfirmation,
} from "@/core/api/routes/providers/daraja-c2b";
import { stripPrefix } from "@/core/db/utils";
import type { VerifyC2BWithTransactionStatusDeps } from "@/core/payments/c2b-status-verification";
import { verifyC2BWithTransactionStatus } from "@/core/payments/c2b-status-verification";
import {
	isC2BConfirmationConflicting,
	isC2BContradicted,
	issueTransactionStatusQuery,
	restoreC2BConfirmation,
} from "@/core/providers/daraja/status-query";
import { enqueueC2BTransactionStatusVerification } from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import { DEFAULT_DUNNING_CONFIG } from "@/core/subscriptions/retry-policy";
import type { PaymentContext } from "@/core/types/context";
import type {
	C2BTransactionStatusVerificationJobData,
	InternalQueues,
} from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { NO_CANCEL } from "@/test-support/daraja";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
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
		const warn = vi.fn<(message: string, fields?: { code?: string }) => void>();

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
			context = {
				options: {
					version: DEFAULT_VERSION,
					trustedIpHeaders: ["x-real-ip"],
					redis: ioRedisAdapter({
						client: raw as never,
						keyPrefix: `c2b-status-${Date.now()}:`,
					}),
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
				paymentRegistry: createTestPaymentRegistry(),
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				requestId: "req_c2b_status",
				logger: {
					debug: () => {},
					info: () => {},
					warn,
					error: () => {},
				},
			} as unknown as PaymentContext;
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
				customer_id: customer.id,
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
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

		const callRoute = (endpoint: unknown, path: string, body: unknown) =>
			(endpoint as (input: unknown) => Promise<unknown>)({
				context,
				body,
				request: new Request(`https://merchant.example.com${path}`, {
					method: "POST",
					headers: { "x-real-ip": SAFARICOM_IP },
				}),
			});

		const confirmPaybill = (
			transId: string,
			billRef: string,
			shillings: number,
		) =>
			callRoute(
				receiveDarajaC2BConfirmation(),
				"/providers/daraja/c2b/confirmation",
				{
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
				},
			);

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

		const deliverResult = (body: unknown) =>
			callRoute(receiveDarajaCallback(), "/payment_intents/callback", body);

		const queuedVerification = async (transId: string) => {
			const job = await queues.payment.getJob(`c2b-status-verify-${transId}-1`);
			expect(job?.data.type).toBe("c2b_transaction_status_verification");
			return job!.data.data as C2BTransactionStatusVerificationJobData;
		};

		const verify = (
			job: C2BTransactionStatusVerificationJobData,
			query: (transactionId: string) => Promise<string>,
			observed?: {
				delays: number[];
				attempts?: number[];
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
					return enqueueC2BTransactionStatusVerification(queues, data, {
						delay,
					});
				},
				storeUnverified: (data, reason) =>
					recordUnverifiedC2BConfirmation(
						{ context } as never,
						restoreC2BConfirmation(
							data.confirmation,
							context.secret,
							context.logger,
						),
						reason,
					),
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

		test("a paybill confirmation pays its invoice only after Daraja reports the receipt Completed, and only once", async () => {
			const invoice = await seedOpenInvoice(5_000);
			await confirmPaybill("QKSTATUS01", invoice.number, 50);
			const before = await settled(invoice.id);
			expect(before).toEqual({ status: "OPEN", receipts: 0, transactions: 0 });
			const job = await queuedVerification("QKSTATUS01");

			const queried: string[] = [];
			const outcome = await verify(job, async (transactionId) => {
				queried.push(transactionId);
				return "oc_status_01";
			});
			const result = statusResult("oc_status_01", "QKSTATUS01", {});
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
				after: await settled(invoice.id),
				next,
			}).toEqual({
				before: { status: "OPEN", receipts: 0, transactions: 0 },
				outcome: "rescheduled",
				queried: ["QKSTATUS01"],
				after: { status: "PAID", receipts: 1, transactions: 1 },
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

			expect(await settled(invoice.id)).toEqual({
				status: "OPEN",
				receipts: 0,
				transactions: 0,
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
				        raw_payload->'verification' as verification
				   from payment_receipts`,
			);
			return rows;
		};

		test("a paybill confirmation with no Pull and no status initiator is kept as an unverified receipt and pays nothing", async () => {
			vi.stubEnv("DARAJA_INITIATOR_NAME", "");
			const invoice = await seedOpenInvoice(5_000);

			const response = await confirmPaybill("QKNOCRED06", invoice.number, 50);
			vi.stubEnv("DARAJA_INITIATOR_NAME", "senly-initiator");

			expect({
				response,
				queued: Boolean(
					await queues.payment.getJob("c2b-status-verify-QKNOCRED06-0"),
				),
				invoice: (await settled(invoice.id)).status,
				transactions: (await settled(invoice.id)).transactions,
				receipts: await unverifiedReceipts(),
				warned: warn.mock.calls.map(([, fields]) => fields?.code),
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
			});
		});

		test("during a status outage the payment is kept as an unverified receipt, queried for 20 hours, and a late Result pays the invoice", async () => {
			const invoice = await seedOpenInvoice(5_000);
			await confirmPaybill("QKSILENT07", invoice.number, 50);
			const job = await queuedVerification("QKSILENT07");
			const observed = {
				delays: [] as number[],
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
				matchedAfter: (await unverifiedReceipts()).map(
					(receipt) => receipt.matched_invoice_id,
				),
				settledCheck: await verify({ ...job, attempt: 9 }, query, observed),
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
				afterLateResult: { status: "PAID", receipts: 1, transactions: 1 },
				matchedAfter: [invoice.id],
				settledCheck: "settled",
			});
		});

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
			}).toEqual({ invoice: "OPEN", transactions: 0, receipts: [] });
		});

		const HASHED_PAYER = createHash("sha256")
			.update("254700000001")
			.digest("hex");

		const confirmHashedPaybill = async (
			transId: string,
			debitParty: string,
		) => {
			const invoice = await seedOpenInvoice(5_000);
			await callRoute(
				receiveDarajaC2BConfirmation(),
				"/providers/daraja/c2b/confirmation",
				{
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
				},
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
				const observed = {
					delays: [] as number[],
					attempts: [] as number[],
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
			const observed = {
				delays: [] as number[],
				attempts: [] as number[],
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

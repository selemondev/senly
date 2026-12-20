import { setDefaultTimeout } from "bun:test";

import {
	flushRuntimeLogs,
	initRuntimeLogger,
	type LogFieldInput,
} from "@senly/logger";
import { subscribeToLogs } from "@senly/logger/stream";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { CollectionMethod } from "@senly/shared";
import type { WideEvent } from "evlog";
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
	receiveDarajaC2BConfirmation,
	receiveDarajaC2BValidation,
	recordUnverifiedC2BConfirmation,
	recoverPulledC2BTransaction,
} from "@/core/api/routes/providers/daraja-c2b";
import { stripPrefix } from "@/core/db/utils";
import {
	FINAL_CHECK_AT_MS,
	UNVERIFIED_REVIEW_ATTEMPT,
} from "@/core/payments/c2b-status-verification";
import { maskPhoneNumber } from "@/core/payments/progress-events";
import {
	issueTransactionStatusQuery,
	protectC2BConfirmation,
} from "@/core/providers/daraja/status-query";
import type { C2BCallbackBody } from "@/core/providers/daraja/types";
import { receiptVerifyJobId } from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import { DEFAULT_DUNNING_CONFIG } from "@/core/subscriptions/retry-policy";
import type { PaymentRequestContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RedisClient } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { createPaybillRegistry, NO_CANCEL } from "@/test-support/daraja";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { type Fake, partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const skip = integrationUnavailableReason();
const SAFARICOM_IP = "196.201.214.200";
const PAYER = "254700000001";

describe.skipIf(skip !== null)(
	"conflicting paybill confirmations (real PostgreSQL + Redis)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let redis: TestRedis;
		let raw: Redis;
		let queues: InternalQueues;
		let context: PaymentRequestContext;
		let keyPrefix: string;
		const warn = vi.fn<(message: string, fields?: LogFieldInput) => void>();
		const error =
			vi.fn<(error: Error | string, fields?: LogFieldInput) => void>();

		const contextWith = (client: Fake<RedisClient>): PaymentRequestContext =>
			partialFake<PaymentRequestContext>({
				options: {
					version: DEFAULT_VERSION,
					trustedIpHeaders: ["x-real-ip"],
					redis: partialFake<RedisClient>(client),
				},
				secret: "c2b-conflict-instance-secret-0123456789",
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
				requestId: "req_c2b_conflict",
				logger: { info: () => {}, warn, error },
			});

		const endpointContext = () =>
			partialFake<Parameters<typeof recordUnverifiedC2BConfirmation>[0]>({
				context,
			});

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
				prefix: `test-c2b-conflict-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
			keyPrefix = `c2b-conflict-${Date.now()}:`;
			context = contextWith(ioRedisAdapter({ client: raw, keyPrefix }));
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
			error.mockClear();
			postedConfirmations.clear();
			await kit.reset();
			await Promise.all(
				Object.values(queues).map((queue) => queue.obliterate({ force: true })),
			);
			await raw.flushall();
		});

		let seq = 0;
		const seedOpenInvoice = async (total: number) => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `c2b-conflict-${Date.now()}-${seq}@example.com`,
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

		const callRoute = (
			ctx: PaymentRequestContext,
			endpoint: DirectEndpoint,
			path: string,
			body: C2BCallbackBody | ReturnType<typeof completedResult>,
		) =>
			endpoint({
				context: ctx,
				request: new Request(`https://merchant.example.com${path}`, {
					method: "POST",
					headers: { "x-real-ip": SAFARICOM_IP },
					body: JSON.stringify(body),
				}),
			});

		const confirmationBody = (
			transId: string,
			billRef: string,
			shillings: number,
			msisdn = PAYER,
		) => ({
			TransactionType: "Pay Bill",
			TransID: transId,
			TransTime: "20261105120000",
			TransAmount: String(shillings),
			BusinessShortCode: "600000",
			BillRefNumber: billRef,
			InvoiceNumber: "",
			OrgAccountBalance: "",
			ThirdPartyTransID: "",
			MSISDN: msisdn,
			FirstName: "Wanjiru",
			MiddleName: "",
			LastName: "",
		});

		const confirm = (
			transId: string,
			billRef: string,
			shillings = 50,
			ctx = context,
			msisdn = PAYER,
		) => {
			const body = confirmationBody(transId, billRef, shillings, msisdn);
			if (!postedConfirmations.has(transId)) {
				postedConfirmations.set(transId, body);
			}
			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			return callRoute(
				ctx,
				receiveDarajaC2BConfirmation() as DirectEndpoint,
				"/providers/daraja/c2b/confirmation",
				body,
			);
		};

		const validate = (transId: string, billRef: string, shillings = 50) =>
			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			callRoute(
				context,
				receiveDarajaC2BValidation() as DirectEndpoint,
				"/providers/daraja/c2b/validation",
				confirmationBody(transId, billRef, shillings),
			);

		const completedResult = (originator: string, transId: string) => ({
			Result: {
				ConversationID: `AG_${originator}`,
				OriginatorConversationID: originator,
				ResultCode: 0,
				ResultDesc: "The service request is processed successfully.",
				ResultType: 0,
				TransactionID: transId,
				ResultParameters: {
					ResultParameter: [
						{ Key: "ReceiptNo", Value: transId },
						{ Key: "TransactionStatus", Value: "Completed" },
						{ Key: "Amount", Value: "50" },
						{ Key: "CreditPartyName", Value: "600000 - Senly Test Ltd" },
						{ Key: "DebitPartyName", Value: `${PAYER} - Wanjiru` },
					],
				},
			},
		});

		const queuedJob = async (transId: string) => {
			const receipt =
				await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
					"DARAJA",
					"mpesa",
					transId,
				);
			if (!receipt) return undefined;
			const job = await queues.payment.getJob(receiptVerifyJobId(receipt.id));
			if (job?.data.type !== "receipt_verify" || job.data.data.attempt !== 1) {
				return undefined;
			}
			return job;
		};

		const protectedConfirmation = (transId: string) =>
			protectC2BConfirmation(postedConfirmations.get(transId)!, context.secret);

		const receipts = async () =>
			(
				await kit.pool.query<{
					provider_transaction_id: string;
					matched_invoice_id: string | null;
					verification: {
						status: string;
						reason: string;
						confirmations?: {
							bill_ref_number: string;
							transaction_amount: number;
							msisdn: string;
						}[];
					} | null;
				}>(
					"select provider_transaction_id, matched_invoice_id, raw->'verification' as verification from payment_receipts",
				)
			).rows;

		const invoiceStatus = async (id: string) =>
			(
				await kit.pool.query<{ status: string }>(
					"select status from invoices where id = $1",
					[id],
				)
			).rows[0]!.status;

		const moneyMoved = async () =>
			(
				await kit.pool.query<{ transactions: number }>(
					"select count(*)::int as transactions from transactions",
				)
			).rows[0]!.transactions;

		const expiredRedisKeys = async () => {
			const keys = await raw.keys(`${keyPrefix}*`);
			if (keys.length > 0) await raw.del(...keys);
		};

		const conflictingReceipt = async (transId: string) => {
			const a = await seedOpenInvoice(5_000);
			const b = await seedOpenInvoice(5_000);
			await confirm(transId, a.number);
			await confirm(transId, b.number);
			return { a, b };
		};

		test("two confirmations of one TransID for different invoices store a conflicting receipt with both masked confirmations and pay neither invoice", async () => {
			const { a, b } = await conflictingReceipt("QKCONFLICT1");

			expect(await receipts()).toEqual([
				{
					provider_transaction_id: "QKCONFLICT1",
					matched_invoice_id: null,
					verification: {
						status: "conflicting",
						code: "DARAJA_C2B_CONFIRMATION_CONFLICT",
						reason: "conflicting_confirmations",
						confirmations: [
							{
								bill_ref_number: a.number,
								transaction_amount: 5_000,
								msisdn: maskPhoneNumber(PAYER),
							},
							{
								bill_ref_number: b.number,
								transaction_amount: 5_000,
								msisdn: maskPhoneNumber(PAYER),
							},
						],
					},
				},
			]);
			expect(JSON.stringify(await receipts())).not.toContain(PAYER);
			expect(await invoiceStatus(a.id)).toBe("OPEN");
			expect(await invoiceStatus(b.id)).toBe("OPEN");
			expect(await moneyMoved()).toBe(0);
		});

		test("a conflicting TransID never settles later, even after its Redis keys expire", async () => {
			const { a, b } = await conflictingReceipt("QKCONFLICT2");
			const before = await receipts();
			await expiredRedisKeys();

			await confirm("QKCONFLICT2", a.number);
			await confirm("QKCONFLICT2", b.number);
			const recovered = await recoverPulledC2BTransaction(endpointContext(), {
				transaction_id: "QKCONFLICT2",
				trx_date: "2026-11-05T12:00:00Z",
				transaction_at: Date.parse("2026-11-05T12:00:00Z"),
				msisdn: PAYER,
				transaction_type: "c2b-pay-bill-debit",
				bill_ref_number: a.number,
				amount: 5_000,
			});

			expect(recovered).toBe("duplicate");
			expect(await receipts()).toEqual(before);
			expect(await invoiceStatus(a.id)).toBe("OPEN");
			expect(await invoiceStatus(b.id)).toBe("OPEN");
			expect(await moneyMoved()).toBe(0);
			expect(await queuedJob("QKCONFLICT2")).toBeDefined();
		});

		test("a Completed Daraja Result for a conflicting TransID pays nothing", async () => {
			const { a } = await conflictingReceipt("QKCONFLICT3");
			const issued = await issueTransactionStatusQuery(
				{
					transactionStatusQuery: async () => ({
						OriginatorConversationID: "oc_conflict_3",
						ConversationID: "AG_ack",
						ResponseCode: "0",
						ResponseDescription: "Accept the service request successfully.",
					}),
				},
				context.options.redis,
				{ transaction_id: "QKCONFLICT3" },
				{
					...NO_CANCEL,
					c2bConfirmation: protectedConfirmation("QKCONFLICT3"),
				},
			);
			expect(issued).toBeDefined();
			await expiredRedisKeys();

			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			await callRoute(
				context,
				receiveDarajaCallback() as DirectEndpoint,
				"/payment_intents/callback",
				completedResult("oc_conflict_3", "QKCONFLICT3"),
			);

			expect(await invoiceStatus(a.id)).toBe("OPEN");
			expect(await moneyMoved()).toBe(0);
		});

		test("a conflicting confirmation after the payment already paid an invoice flags the receipt, keeps the payment and logs that it was already settled", async () => {
			const invoice = await seedOpenInvoice(5_000);
			const other = await seedOpenInvoice(5_000);
			await confirm("QKPAIDFIRST", invoice.number);
			expect(await queuedJob("QKPAIDFIRST")).toBeDefined();
			await issueTransactionStatusQuery(
				{
					transactionStatusQuery: async () => ({
						OriginatorConversationID: "oc_paid_first",
						ConversationID: "AG_ack",
						ResponseCode: "0",
						ResponseDescription: "Accept the service request successfully.",
					}),
				},
				context.options.redis,
				{ transaction_id: "QKPAIDFIRST" },
				{ ...NO_CANCEL, c2bConfirmation: protectedConfirmation("QKPAIDFIRST") },
			);
			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			await callRoute(
				context,
				receiveDarajaCallback() as DirectEndpoint,
				"/payment_intents/callback",
				completedResult("oc_paid_first", "QKPAIDFIRST"),
			);
			expect(await invoiceStatus(invoice.id)).toBe("PAID");

			await initRuntimeLogger("c2b-conflict-test", { silent: true });
			const logged: WideEvent[] = [];
			const unsubscribe = subscribeToLogs((event) => {
				logged.push(event);
			});
			try {
				await confirm("QKPAIDFIRST", other.number);
				await flushRuntimeLogs();
			} finally {
				unsubscribe();
			}

			expect(
				logged.filter((event) =>
					JSON.stringify(event).includes(
						"the payment already paid an invoice from the first confirmation",
					),
				),
			).toHaveLength(1);
			const [receipt] = await receipts();
			expect(receipt).toMatchObject({
				provider_transaction_id: "QKPAIDFIRST",
				matched_invoice_id: invoice.id,
				verification: {
					status: "conflicting",
					reason: "conflicting_confirmations",
				},
			});
			expect(receipt!.verification!.confirmations).toHaveLength(2);
			expect(await invoiceStatus(invoice.id)).toBe("PAID");
			expect(await invoiceStatus(other.id)).toBe("OPEN");
			expect(await moneyMoved()).toBe(1);
		});

		test("a Redis client without setIfAbsent stores the receipt as verification_unavailable and queues only its end-of-schedule review", async () => {
			const invoice = await seedOpenInvoice(5_000);
			const limited = ioRedisAdapter({
				client: raw,
				keyPrefix: `limited-${Date.now()}:`,
			});
			const withoutSetIfAbsent = contextWith({
				get: limited.get.bind(limited),
				set: limited.set.bind(limited),
				consume: limited.consume.bind(limited),
			});

			await confirm("QKNOATOMIC1", invoice.number, 50, withoutSetIfAbsent);

			expect(await receipts()).toEqual([
				{
					provider_transaction_id: "QKNOATOMIC1",
					matched_invoice_id: null,
					verification: {
						status: "unverified",
						code: "DARAJA_C2B_VERIFICATION_UNAVAILABLE",
						reason: "verification_unavailable",
					},
				},
			]);
			expect(await queuedJob("QKNOATOMIC1")).toBeUndefined();
			const noAtomicReceipt =
				await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
					"DARAJA",
					"mpesa",
					"QKNOATOMIC1",
				);
			expect(noAtomicReceipt).not.toBeNull();
			const review = await queues.payment.getJob(
				receiptVerifyJobId(noAtomicReceipt!.id),
			);
			expect(review?.data.type).toBe("receipt_verify");
			expect(
				review?.data.type === "receipt_verify"
					? review.data.data.attempt
					: undefined,
			).toBe(UNVERIFIED_REVIEW_ATTEMPT);
			expect({
				counts: await queues.payment.getJobCounts("waiting", "delayed"),
				reviewDelay: review?.opts.delay,
			}).toEqual({
				counts: { waiting: 0, delayed: 1 },
				reviewDelay: FINAL_CHECK_AT_MS,
			});
			expect(await invoiceStatus(invoice.id)).toBe("OPEN");
		});

		test("a confirmation for another invoice than the one validated is a conflict", async () => {
			const validated = await seedOpenInvoice(5_000);
			const other = await seedOpenInvoice(5_000);
			await validate("QKVALIDATE1", validated.number);

			await confirm("QKVALIDATE1", other.number);

			const [receipt] = await receipts();
			expect(receipt?.verification).toMatchObject({
				reason: "conflicting_confirmations",
			});
			expect(
				receipt?.verification?.confirmations?.map((c) => c.bill_ref_number),
			).toEqual([validated.number, other.number]);
			expect(await queuedJob("QKVALIDATE1")).toBeUndefined();
			expect(await invoiceStatus(other.id)).toBe("OPEN");
		});

		const detectedReceipt = (transId: string) => ({
			provider_transaction_id: transId,
			matched_invoice_id: null,
			verification: {
				status: "unverified",
				code: "DARAJA_C2B_VERIFICATION_UNAVAILABLE",
				reason: "no_transaction_status_result",
			},
		});

		test("a confirmation that matches its validation is queued for status verification", async () => {
			const invoice = await seedOpenInvoice(5_000);
			await validate("QKVALIDATE2", invoice.number);

			await confirm("QKVALIDATE2", invoice.number);

			expect(await receipts()).toEqual([detectedReceipt("QKVALIDATE2")]);
			expect(await queuedJob("QKVALIDATE2")).toBeDefined();
		});

		test("a confirmation with no validation behind it is queued like any first confirmation", async () => {
			const invoice = await seedOpenInvoice(5_000);

			await confirm("QKNOVALID01", invoice.number);

			expect(await receipts()).toEqual([detectedReceipt("QKNOVALID01")]);
			expect(await queuedJob("QKNOVALID01")).toBeDefined();
		});

		test("concurrent relabels never replace conflicting_confirmations on a conflicting receipt", async () => {
			const { a, b } = await conflictingReceipt("QKRELABEL01");
			const body = confirmationBody("QKRELABEL01", a.number, 50);
			const evidence = [
				{
					bill_ref_number: a.number,
					transaction_amount: 5_000,
					msisdn: PAYER,
				},
				{
					bill_ref_number: b.number,
					transaction_amount: 5_000,
					msisdn: PAYER,
				},
			];
			const before = await receipts();

			await Promise.all(
				Array.from({ length: 12 }, (_, index) =>
					recordUnverifiedC2BConfirmation(
						endpointContext(),
						body,
						(
							[
								"no_transaction_status_result",
								"contradicted_by_transaction_status",
								"verification_unavailable",
								"conflicting_confirmations",
							] as const
						)[index % 4]!,
						evidence,
					),
				),
			);

			expect(await receipts()).toEqual(before);
		});

		test("concurrent relabels of an unverified receipt end as conflicting with both confirmations", async () => {
			const a = await seedOpenInvoice(5_000);
			const b = await seedOpenInvoice(5_000);
			const body = confirmationBody("QKRELABEL02", a.number, 50);
			await recordUnverifiedC2BConfirmation(
				endpointContext(),
				body,
				"verification_unavailable",
			);
			const evidence = [
				{ bill_ref_number: a.number, transaction_amount: 5_000, msisdn: PAYER },
				{ bill_ref_number: b.number, transaction_amount: 5_000, msisdn: PAYER },
			];

			await Promise.all([
				...Array.from({ length: 6 }, () =>
					recordUnverifiedC2BConfirmation(
						endpointContext(),
						body,
						"no_transaction_status_result",
					),
				),
				recordUnverifiedC2BConfirmation(
					endpointContext(),
					body,
					"conflicting_confirmations",
					evidence,
				),
				...Array.from({ length: 6 }, () =>
					recordUnverifiedC2BConfirmation(
						endpointContext(),
						body,
						"contradicted_by_transaction_status",
					),
				),
			]);

			const [receipt] = await receipts();
			expect(receipt?.verification).toMatchObject({
				status: "conflicting",
				reason: "conflicting_confirmations",
			});
			expect(receipt?.verification?.confirmations).toHaveLength(2);
		});
	},
);

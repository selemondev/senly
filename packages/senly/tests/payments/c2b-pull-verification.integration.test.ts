import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { CollectionMethod } from "@senly/shared";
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

import { recoverPulledC2BTransaction } from "@/core/api/routes/providers/daraja-c2b";
import { stripPrefix } from "@/core/db/utils";
import { verifyC2BConfirmation } from "@/core/payments/pull-sweeper";
import {
	buildC2BConfirmationFromPull,
	processC2BConfirmation,
} from "@/core/providers/daraja/process";
import type {
	ParsedPullTransaction,
	ParsedPullTransactions,
} from "@/core/providers/daraja/types";
import { enqueueC2BConfirmationVerification } from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import { createRuntimeEvents } from "@/core/runtime/events";
import { DEFAULT_DUNNING_CONFIG } from "@/core/subscriptions/retry-policy";
import type {
	GenericEndpointContext,
	PaymentContext,
	PaymentRequestContext,
} from "@/core/types/context";
import type {
	C2BConfirmationVerificationJobData,
	InternalQueues,
} from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const skip = integrationUnavailableReason();

const PAID_AT_MS = Date.UTC(2026, 9, 11, 9, 0, 0);

describe.skipIf(skip !== null)(
	"C2B confirmations settle only from Pull (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let raw: Redis;
		let queues: InternalQueues;
		let context: PaymentContext;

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
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-c2b-verify-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
			context = partialFake<PaymentRequestContext>({
				options: {
					version: DEFAULT_VERSION,
					redis: ioRedisAdapter({
						client: raw,
						keyPrefix: `c2b-verify-${Date.now()}:`,
					}),
				},
				secret: "c2b-pull-instance-secret-0123456789",
				dunning: DEFAULT_DUNNING_CONFIG,
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: queues,
				runtimeEvents: createRuntimeEvents(),
				plugins: [],
				pluginEvents: {},
				requestId: "req_c2b_verify",
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
					logWarning: () => {},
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
			await kit.reset();
			await Promise.all(
				Object.values(queues).map((queue) => queue.obliterate({ force: true })),
			);
		});

		let seq = 0;
		const seedOpenInvoice = async (total: number) => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `c2b-verify-${Date.now()}-${seq}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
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

		const invoiceStatus = async (invoiceId: string) => {
			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from invoices where id = $1",
				[invoiceId],
			);
			return rows[0]!.status;
		};

		const settledCounts = async () => {
			const { rows } = await kit.pool.query<{
				receipts: number;
				transactions: number;
			}>(
				`select
				   (select count(*)::int from payment_receipts) as receipts,
				   (select count(*)::int from transactions) as transactions`,
			);
			return rows[0]!;
		};

		const pulledRow = (
			transId: string,
			billRef: string,
			amount: number,
		): ParsedPullTransaction => ({
			transaction_id: transId,
			trx_date: "2026-10-11 12:00:00",
			transaction_at: PAID_AT_MS,
			msisdn: "254700000001",
			transaction_type: "Pay Bill",
			bill_ref_number: billRef,
			amount,
		});

		const pullPage = (
			rows: ParsedPullTransaction[],
		): ParsedPullTransactions => ({
			response_code: rows.length ? "1000" : "1001",
			empty: rows.length === 0,
			total_returned: rows.length,
			transactions: rows,
		});

		const receiveLive = async (claim: ParsedPullTransaction) => {
			const result = await processC2BConfirmation(
				context,
				buildC2BConfirmationFromPull(claim),
				{ holdForVerification: true },
			);
			expect(result.pending_verification).toBe(true);
			return {
				transaction_id: result.callback.transaction_id,
				transaction_time: result.callback.transaction_time,
				amount: result.callback.transaction_amount,
				business_short_code: result.callback.business_short_code,
				bill_ref_number: result.callback.bill_ref_number,
				attempt: 0,
			} satisfies C2BConfirmationVerificationJobData;
		};

		const verify = (
			job: C2BConfirmationVerificationJobData,
			listed: ParsedPullTransaction[],
			warn: (message: string) => void = () => {},
		) =>
			verifyC2BConfirmation(job, {
				nowMs: PAID_AT_MS + 60_000,
				pullPage: async (_window, offset) =>
					pullPage(offset === 0 ? listed : []),
				recover: (tx) =>
					recoverPulledC2BTransaction(
						partialFake<GenericEndpointContext>({ context }),
						tx,
					),
				reschedule: (data, delay) =>
					enqueueC2BConfirmationVerification(queues, data, { delay }),
				logger: { warn },
			});

		const receipts = async () => {
			const { rows } = await kit.pool.query<{
				amount: number;
				payment_reference: string;
				matched_invoice_id: string | null;
			}>(
				"select amount, payment_reference, matched_invoice_id from payment_receipts",
			);
			return rows;
		};

		test("a forged confirmation naming an open invoice and its exact amount never pays it", async () => {
			const invoice = await seedOpenInvoice(5_000);
			const job = await receiveLive(
				pulledRow("QKFORGED01", invoice.number, 5_000),
			);

			const outcomes = [];
			for (let attempt = 0; attempt <= 3; attempt++) {
				outcomes.push(await verify({ ...job, attempt }, []));
			}

			expect(outcomes).toEqual([
				"rescheduled",
				"rescheduled",
				"rescheduled",
				"not_found",
			]);
			expect(
				await queues.payment.getJob("c2b-verify-QKFORGED01-1"),
			).toBeTruthy();
			expect(await invoiceStatus(invoice.id)).toBe("OPEN");
			expect(await settledCounts()).toEqual({ receipts: 0, transactions: 0 });
		});

		test("a genuine confirmation pays the invoice once Pull lists its TransID, and only once", async () => {
			const invoice = await seedOpenInvoice(5_000);
			const genuine = pulledRow("QKGENUINE1", invoice.number, 5_000);
			const job = await receiveLive(genuine);

			expect(await invoiceStatus(invoice.id)).toBe("OPEN");
			expect(await verify(job, [genuine])).toBe("recovered");
			expect(await invoiceStatus(invoice.id)).toBe("PAID");

			expect(await verify(job, [genuine])).toBe("duplicate");
			expect(
				await recoverPulledC2BTransaction(
					partialFake<GenericEndpointContext>({ context }),
					genuine,
				),
			).toBe("duplicate");
			expect(await settledCounts()).toEqual({ receipts: 1, transactions: 1 });
		});

		test("payment_intent.updated for the invoice's open intent never carries the previous phone", async () => {
			const invoice = await seedOpenInvoice(5_000);
			const { rows: owners } = await kit.pool.query<{ customer_id: string }>(
				"select customer_id from invoices where id = $1",
				[invoice.id],
			);
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 100,
				currency: "KES",
				phone_number: "+254711111111",
				customer_id: owners[0]!.customer_id,
				provider: "DARAJA",
				description: "Old",
				invoice_id: invoice.id,
			});
			await kit.pool.query(
				"update invoices set payment_intent_id = $1 where id = $2",
				[stripPrefix(intent.id), invoice.id],
			);
			const genuine = pulledRow("QKPHONE001", invoice.number, 5_000);

			expect(await verify(await receiveLive(genuine), [genuine])).toBe(
				"recovered",
			);
			const { rows } = await kit.pool.query<{
				data: { previous_attributes: Record<string, string | number> };
			}>(
				"select data from events where type = 'payment_intent.updated' and idempotency_key like '%c2b-safe-update%'",
			);
			expect(rows.map((row) => row.data.previous_attributes)).toEqual([
				{ amount: 100, description: "Old" },
			]);
			expect(JSON.stringify(rows)).not.toContain("711111111");
		});

		test("a forged payload holding a genuine TransID records the Pull row's amount, not its own", async () => {
			const invoice = await seedOpenInvoice(5_000);
			const job = await receiveLive(
				pulledRow("QKMISMATCH", invoice.number, 5_000),
			);
			const warn = vi.fn();

			expect(
				await verify(job, [pulledRow("QKMISMATCH", invoice.number, 100)], warn),
			).toBe("recovered");
			expect(warn).toHaveBeenCalledOnce();
			expect(await invoiceStatus(invoice.id)).toBe("OPEN");
			expect(await receipts()).toEqual([
				{
					amount: 100,
					payment_reference: invoice.number,
					matched_invoice_id: invoice.id,
				},
			]);
		});

		test("a forged payload naming another invoice pays only the invoice Pull lists, once", async () => {
			const target = await seedOpenInvoice(5_000);
			const genuine = await seedOpenInvoice(3_000);
			const job = await receiveLive(
				pulledRow("QKREDIRECT", target.number, 5_000),
			);
			const pulled = pulledRow("QKREDIRECT", genuine.number, 3_000);
			const warn = vi.fn();

			expect(await verify(job, [pulled], warn)).toBe("recovered");
			expect(warn).toHaveBeenCalledOnce();
			expect(await invoiceStatus(target.id)).toBe("OPEN");
			expect(await invoiceStatus(genuine.id)).toBe("PAID");

			expect(await verify(job, [pulled], warn)).toBe("duplicate");
			expect(await settledCounts()).toEqual({ receipts: 1, transactions: 1 });
			expect(await receipts()).toEqual([
				{
					amount: 3_000,
					payment_reference: genuine.number,
					matched_invoice_id: genuine.id,
				},
			]);
		});
	},
);

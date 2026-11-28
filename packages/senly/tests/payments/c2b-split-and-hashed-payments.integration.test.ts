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

import { settleC2BConfirmationBody } from "@/core/api/routes/providers/daraja-c2b";
import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import {
	creditPaymentReceipt,
	findPaymentReceipt,
	listPaymentReceipts,
} from "@/core/payments/credit-payment-receipt";
import { MASK } from "@/core/payments/progress-events";
import type { C2BCallbackBody } from "@/core/providers/daraja/types";
import { paymentReceiptListRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";
import { confirmedBy } from "@/test-support/settle-check";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"Paybill confirmations that split, overpay, exceed the M-PESA limit or carry a hashed MSISDN (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let raw: Redis;
		let context: PaymentContext;
		const queuedJobs: Array<{ name: string; data: unknown }> = [];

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
			// SAFETY: the C2B settle and receipt paths read only these PaymentContext fields; ioRedisAdapter takes an ioredis client.
			context = {
				options: {
					version: DEFAULT_VERSION,
					redis: ioRedisAdapter({
						client: raw as never,
						keyPrefix: `c2b-split-${Date.now()}:`,
					}),
				},
				version: DEFAULT_VERSION,
				appName: "test",
				secret: "c2b-test-instance-secret-0123456789",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: {
					payment: {
						add: async (name: string, data: unknown) => {
							queuedJobs.push({ name, data });
							return { id: `job_${queuedJobs.length}` };
						},
						getJob: async () => null,
					},
				},
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				requestId: "req_c2b_split",
				logger: {
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			} as unknown as PaymentContext;
		}, 120_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			raw?.disconnect();
			await redis?.teardown();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			await raw.flushdb();
			queuedJobs.length = 0;
		});

		let seq = 0;
		const seedOpenInvoice = async (total: number) => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `c2b-split-${Date.now()}-${seq}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
			});
			const number = `BAL-${String(seq).padStart(6, "0")}`;
			await kit.pool.query(
				`update invoices
				   set status = 'OPEN', subtotal = $1, total = $1, amount_due = $1,
				       vat_basis = 'cash', number = $3, finalized_at = now(), updated_at = now()
				 where id = $2`,
				[total, stripPrefix(invoice.id), number],
			);
			return {
				id: stripPrefix(invoice.id),
				number,
				customerId: stripPrefix(customer.id),
			};
		};

		const paybill = (
			transId: string,
			billRef: string,
			transAmount: string,
		): C2BCallbackBody => ({
			TransactionType: "Pay Bill",
			TransID: transId,
			TransTime: "20261105120000",
			TransAmount: transAmount,
			BusinessShortCode: "600000",
			BillRefNumber: billRef,
			InvoiceNumber: "",
			OrgAccountBalance: "",
			ThirdPartyTransID: "",
			MSISDN: "254700000001",
			FirstName: "Wanjiru",
			MiddleName: "",
			LastName: "",
		});

		const settle = (body: C2BCallbackBody) =>
			// SAFETY: settleC2BConfirmationBody reads only ctx.context and ctx.body from the endpoint context.
			settleC2BConfirmationBody(
				{ context, body } as never,
				body,
				confirmedBy("transaction_status"),
			);

		const moneyState = async (invoiceId: string, customerId: string) => {
			const { rows } = await kit.pool.query<{
				amount_paid: number;
				amount_due: number;
				balance: number;
				receipts: number;
				receipt_credits: number;
				transactions: number;
			}>(
				`select
				   (select amount_paid::int from invoices where id = $1) as amount_paid,
				   (select amount_due::int from invoices where id = $1) as amount_due,
				   coalesce((select balance::int from customer_balances where customer_id = $2 and currency = 'KES'), 0) as balance,
				   (select count(*)::int from payment_receipts) as receipts,
				   (select count(*)::int from customer_balance_transactions
				      where type = 'PAYMENT_RECEIPT') as receipt_credits,
				   (select count(*)::int from transactions) as transactions`,
				[invoiceId, customerId],
			);
			return rows[0]!;
		};

		const HASHED_MSISDN =
			"2b2a5c0e1e4e0b3b6f7d4f2a8c9e1d3f5a7b9c0d2e4f6a8b0c1d3e5f7a9b1c3d";

		const receiptRow = async (transId: string) =>
			(
				await kit.pool.query<{
					amount: number;
					payer_is_masked: boolean;
					normalized_payer_phone_number: string | null;
					matched_invoice_id: string | null;
					raw_payload: { payload: { MSISDN: string } };
				}>(
					`select amount, payer_is_masked, normalized_payer_phone_number,
					        matched_invoice_id, raw_payload
					   from payment_receipts where provider_transaction_id = $1`,
					[transId],
				)
			).rows[0];

		test("8 different part payments of one invoice arriving together are all applied", async () => {
			const invoice = await seedOpenInvoice(10_000);

			const results = await Promise.allSettled(
				Array.from({ length: 8 }, (_, index) =>
					settle(paybill(`QKSPLIT00${index}`, invoice.number, "10")),
				),
			);

			expect(results.map((result) => result.status)).toEqual(
				Array.from({ length: 8 }, () => "fulfilled"),
			);
			expect(await moneyState(invoice.id, invoice.customerId)).toEqual({
				amount_paid: 8_000,
				amount_due: 2_000,
				balance: 0,
				receipts: 8,
				receipt_credits: 8,
				transactions: 8,
			});
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		}, 60_000);

		test("3 payments of KES 60 for an invoice of KES 100 arriving together pay it once, credit the first surplus and queue one automatic refund", async () => {
			const invoice = await seedOpenInvoice(10_000);

			const results = await Promise.allSettled(
				Array.from({ length: 3 }, (_, index) =>
					settle(paybill(`QKOVER000${index}`, invoice.number, "60")),
				),
			);

			expect(results.map((result) => result.status)).toEqual(
				Array.from({ length: 3 }, () => "fulfilled"),
			);
			const { rows: refunds } = await kit.pool.query<{ amount: number }>(
				"select amount from refunds",
			);
			const money = await moneyState(invoice.id, invoice.customerId);
			expect({
				amount_paid: money.amount_paid,
				receipts: money.receipts,
				received: money.amount_paid + money.balance + refunds[0]!.amount,
				refunds: refunds.length,
				refundJobs: queuedJobs.filter((job) => job.name.includes("refund"))
					.length,
			}).toEqual({
				amount_paid: 10_000,
				receipts: 3,
				received: 18_000,
				refunds: 1,
				refundJobs: 1,
			});
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		}, 60_000);

		test("a paybill payment of KES 300,000 for an invoice of that amount is paid in full and stored at that amount", async () => {
			const invoice = await seedOpenInvoice(30_000_000);

			const outcome = await settle(
				paybill("QKBIG00002", invoice.number, "300000"),
			);

			expect({
				outcome,
				money: await moneyState(invoice.id, invoice.customerId),
				receipt: (await receiptRow("QKBIG00002"))?.amount,
			}).toEqual({
				outcome: "recovered",
				money: {
					amount_paid: 30_000_000,
					amount_due: 0,
					balance: 0,
					receipts: 1,
					receipt_credits: 0,
					transactions: 1,
				},
				receipt: 30_000_000,
			});
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		}, 60_000);

		test("a part payment whose MSISDN is a C2B v1 hash is applied and its receipt is marked masked with no normalized phone", async () => {
			const invoice = await seedOpenInvoice(10_000);

			const outcome = await settle({
				...paybill("QKHASH0002", invoice.number, "40"),
				MSISDN: HASHED_MSISDN,
			});

			const receipt = await receiptRow("QKHASH0002");
			expect({
				outcome,
				money: await moneyState(invoice.id, invoice.customerId),
				masked: receipt?.payer_is_masked,
				normalized: receipt?.normalized_payer_phone_number,
				storedMsisdn: receipt?.raw_payload.payload.MSISDN,
			}).toEqual({
				outcome: "recovered",
				money: {
					amount_paid: 4_000,
					amount_due: 6_000,
					balance: 0,
					receipts: 1,
					receipt_credits: 1,
					transactions: 1,
				},
				masked: true,
				normalized: null,
				storedMsisdn: "[redacted]",
			});
		}, 60_000);

		test("10 concurrent deliveries of a hashed-MSISDN part payment apply it once", async () => {
			const invoice = await seedOpenInvoice(10_000);
			const body = {
				...paybill("QKHASH0003", invoice.number, "40"),
				MSISDN: HASHED_MSISDN,
			};

			const results = await Promise.allSettled(
				Array.from({ length: 10 }, () => settle({ ...body })),
			);

			expect(results.filter((result) => result.status === "rejected")).toEqual(
				[],
			);
			expect(await moneyState(invoice.id, invoice.customerId)).toEqual({
				amount_paid: 4_000,
				amount_due: 6_000,
				balance: 0,
				receipts: 1,
				receipt_credits: 1,
				transactions: 1,
			});
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		}, 60_000);

		test("an unmatched hashed-MSISDN receipt credited to a customer adds its amount to the balance once", async () => {
			const invoice = await seedOpenInvoice(10_000);
			expect(
				await settle({
					...paybill("QKHASH0004", "NO-SUCH-REF", "75"),
					MSISDN: HASHED_MSISDN,
				}),
			).toBe("unmatched");
			const receipt = await receiptRow("QKHASH0004");
			expect(receipt?.matched_invoice_id).toBeNull();
			const { rows } = await kit.pool.query<{ id: string }>(
				"select id from payment_receipts where provider_transaction_id = 'QKHASH0004'",
			);

			const credits = await Promise.all(
				Array.from({ length: 5 }, () =>
					creditPaymentReceipt(
						kit.internalAdapter,
						kit.adapter,
						{ receiptId: rows[0]!.id, customerId: invoice.customerId },
						{ apiVersion: DEFAULT_VERSION, requestId: "req_credit_hash" },
					),
				),
			);

			expect(credits.filter((credit) => credit.created)).toHaveLength(1);
			expect(await moneyState(invoice.id, invoice.customerId)).toMatchObject({
				balance: 7_500,
				receipts: 1,
				receipt_credits: 1,
			});
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		}, 60_000);

		test("a hashed-MSISDN paybill confirmation puts the full hash in no receipt, credit, event or delivery response", async () => {
			const invoice = await seedOpenInvoice(10_000);
			await settle({
				...paybill("QKHASH0005", invoice.number, "40"),
				MSISDN: HASHED_MSISDN,
			});
			await settle({
				...paybill("QKHASH0006", "NO-SUCH-REF", "75"),
				MSISDN: HASHED_MSISDN,
			});
			const { rows: stored } = await kit.pool.query<{
				id: string;
				provider_transaction_id: string;
				payer_phone_number: string;
			}>(
				"select id, provider_transaction_id, payer_phone_number from payment_receipts order by provider_transaction_id",
			);
			const unmatched = stored.find(
				(row) => row.provider_transaction_id === "QKHASH0006",
			);

			const credit = await creditPaymentReceipt(
				kit.internalAdapter,
				kit.adapter,
				{ receiptId: unmatched!.id, customerId: invoice.customerId },
				{ apiVersion: DEFAULT_VERSION, requestId: "req_credit_hash_leak" },
			);
			const listed = await listPaymentReceipts(
				kit.adapter,
				paymentReceiptListRequestSchema.parse({ limit: 10 }),
			);
			const retrieved = await Promise.all(
				stored.map((row) => findPaymentReceipt(kit.adapter, row.id)),
			);
			const { rows: events } = await kit.pool.query<{ body: string }>(
				"select row_to_json(e)::text as body from events e",
			);
			const { rows: deliveries } = await kit.pool.query<{ body: string }>(
				"select row_to_json(d)::text as body from webhook_deliveries d",
			);

			expect(stored.map((row) => row.payer_phone_number)).toEqual([
				HASHED_MSISDN,
				HASHED_MSISDN,
			]);
			expect(listed.data.map((receipt) => receipt.payer_phone_number)).toEqual([
				MASK,
				MASK,
			]);
			const surfaces = {
				credit: JSON.stringify({
					receipt: credit.receipt,
					paymentIntent: credit.paymentIntent,
					transaction: credit.transaction,
					application: credit.application,
					events: credit.events,
				}),
				listed: JSON.stringify(listed),
				retrieved: JSON.stringify(retrieved),
				events: events.map((row) => row.body).join("\n"),
				deliveries: deliveries.map((row) => row.body).join("\n"),
			};
			expect(events.length).toBeGreaterThan(0);
			expect(
				Object.entries(surfaces).map(([name, body]) => [
					name,
					body.includes(HASHED_MSISDN),
				]),
			).toEqual([
				["credit", false],
				["listed", false],
				["retrieved", false],
				["events", false],
				["deliveries", false],
			]);
		}, 60_000);
	},
);

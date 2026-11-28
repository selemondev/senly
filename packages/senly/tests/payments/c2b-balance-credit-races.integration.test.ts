import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { CollectionMethod, Currency, EventsEnum } from "@senly/shared";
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
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { creditPaymentReceipt } from "@/core/payments/credit-payment-receipt";
import { announceLinkedPaymentReceipt } from "@/core/payments/linked-payment-receipt";
import type { C2BCallbackBody } from "@/core/providers/daraja/types";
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
	"Paybill money credited to a customer balance (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let raw: Redis;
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
			// SAFETY: the C2B settle and receipt paths read only these PaymentContext fields; ioRedisAdapter takes an ioredis client.
			context = {
				options: {
					version: DEFAULT_VERSION,
					redis: ioRedisAdapter({
						client: raw as never,
						keyPrefix: `c2b-balance-${Date.now()}:`,
					}),
				},
				version: DEFAULT_VERSION,
				appName: "test",
				secret: "c2b-test-instance-secret-0123456789",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				requestId: "req_c2b_balance",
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
		});

		let seq = 0;
		const seedOpenInvoice = async (total: number) => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `c2b-balance-${Date.now()}-${seq}@example.com`,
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

		test("20 concurrent deliveries of one part payment credit and apply it once", async () => {
			const invoice = await seedOpenInvoice(10_000);
			const body = paybill("QKPART0001", invoice.number, "40");

			const results = await Promise.allSettled(
				Array.from({ length: 20 }, () => settle({ ...body })),
			);

			expect(results.filter((r) => r.status === "rejected")).toEqual([]);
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

		test("10 concurrent credits of one unmatched receipt credit the balance once", async () => {
			const invoice = await seedOpenInvoice(10_000);
			expect(await settle(paybill("QKLOOSE001", "NO-SUCH-REF", "75"))).toBe(
				"unmatched",
			);
			const { rows } = await kit.pool.query<{ id: string }>(
				"select id from payment_receipts where provider_transaction_id = 'QKLOOSE001'",
			);

			const results = await Promise.allSettled(
				Array.from({ length: 10 }, () =>
					creditPaymentReceipt(
						kit.internalAdapter,
						kit.adapter,
						{ receiptId: rows[0]!.id, customerId: invoice.customerId },
						{ apiVersion: DEFAULT_VERSION, requestId: "req_credit" },
					),
				),
			);

			expect(results.filter((r) => r.status === "rejected")).toEqual([]);
			expect(
				results.filter((r) => r.status === "fulfilled" && r.value.created),
			).toHaveLength(1);
			expect(await moneyState(invoice.id, invoice.customerId)).toMatchObject({
				balance: 7_500,
				receipts: 1,
				receipt_credits: 1,
			});
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		}, 60_000);

		test("an unmatched receipt later linked to a payment announces payment_receipt.linked once", async () => {
			const invoice = await seedOpenInvoice(10_000);
			expect(await settle(paybill("QKLINK0001", "NO-SUCH-REF", "75"))).toBe(
				"unmatched",
			);
			const { rows } = await kit.pool.query<{ id: string }>(
				"select id from payment_receipts where provider_transaction_id = 'QKLINK0001'",
			);
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 7_500,
				currency: Currency.KES,
				phone_number: "+254700000001",
				customer_id: invoice.customerId,
				provider: "DARAJA",
			});
			const claimed = await kit.internalAdapter.claimPaymentReceipt(
				rows[0]!.id,
				stripPrefix(intent.id),
			);
			const writer = { apiVersion: DEFAULT_VERSION, requestId: "req_link" };

			const first = await announceLinkedPaymentReceipt(
				context,
				claimed!,
				writer,
			);
			const again = await announceLinkedPaymentReceipt(
				context,
				claimed!,
				writer,
			);

			expect(first).toMatchObject({
				type: EventsEnum.PAYMENT_RECEIPT_LINKED,
				data: {
					payment_receipt: {
						payment_intent_id: intent.id,
						customer_id: addPrefix("customers", invoice.customerId),
						status: "matched",
					},
				},
			});
			expect(again?.id).toBe(first?.id);
		}, 60_000);

		test("20 concurrent deliveries of one exact payment pay the invoice once", async () => {
			const invoice = await seedOpenInvoice(10_000);
			const body = paybill("QKFULL0001", invoice.number, "100");

			const results = await Promise.allSettled(
				Array.from({ length: 20 }, () => settle({ ...body })),
			);

			expect(results.filter((r) => r.status === "rejected")).toEqual([]);
			const { rows } = await kit.pool.query<{ succeeded: number }>(
				"select count(*)::int as succeeded from payment_intents where status = 'SUCCEEDED'",
			);
			expect({
				money: await moneyState(invoice.id, invoice.customerId),
				succeeded: rows[0]!.succeeded,
			}).toEqual({
				money: {
					amount_paid: 10_000,
					amount_due: 0,
					balance: 0,
					receipts: 1,
					receipt_credits: 0,
					transactions: 1,
				},
				succeeded: 1,
			});
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		}, 60_000);

		test("a redelivered confirmation racing a manual credit of its receipt records the money once", async () => {
			const invoice = await seedOpenInvoice(10_000);
			await kit.pool.query(
				"update invoices set status = 'DRAFT' where id = $1",
				[invoice.id],
			);
			const body = paybill("QKREOPEN01", invoice.number, "100");
			expect(await settle(body)).toBe("unmatched");
			await kit.pool.query(
				"update invoices set status = 'OPEN' where id = $1",
				[invoice.id],
			);
			const { rows } = await kit.pool.query<{ id: string }>(
				"select id from payment_receipts where provider_transaction_id = 'QKREOPEN01'",
			);

			await Promise.allSettled([
				settle({ ...body }),
				creditPaymentReceipt(
					kit.internalAdapter,
					kit.adapter,
					{ receiptId: rows[0]!.id, customerId: invoice.customerId },
					{ apiVersion: DEFAULT_VERSION, requestId: "req_credit" },
				),
				settle({ ...body }),
			]);

			const money = await moneyState(invoice.id, invoice.customerId);
			expect(money.amount_paid + money.balance).toBe(10_000);
			expect(money.receipts).toBe(1);
			expect(money.transactions).toBe(1);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		}, 60_000);

		test("a paybill payment with cents is kept as an unmatched receipt and pays nothing", async () => {
			const invoice = await seedOpenInvoice(10_000);

			const outcome = await settle(
				paybill("QKCENTS001", invoice.number, "40.50"),
			);

			const { rows } = await kit.pool.query<{
				amount: number;
				matched_invoice_id: string | null;
				payment_intent_id: string | null;
			}>(
				"select amount, matched_invoice_id, payment_intent_id from payment_receipts",
			);
			expect({
				outcome,
				receipts: rows,
				money: await moneyState(invoice.id, invoice.customerId),
			}).toEqual({
				outcome: "unmatched",
				receipts: [
					{ amount: 4_050, matched_invoice_id: null, payment_intent_id: null },
				],
				money: {
					amount_paid: 0,
					amount_due: 10_000,
					balance: 0,
					receipts: 1,
					receipt_credits: 0,
					transactions: 0,
				},
			});
		}, 60_000);

		test("a paybill payment above KES 250,000 for an invoice of that amount is recorded, not dropped", async () => {
			const invoice = await seedOpenInvoice(30_000_000);

			const outcome = await settle(
				paybill("QKBIG00001", invoice.number, "300000"),
			).catch(
				(error: { errorCode?: string }) => error.errorCode ?? String(error),
			);

			const { rows } = await kit.pool.query<{ amount: number }>(
				"select amount from payment_receipts where provider_transaction_id = 'QKBIG00001'",
			);
			expect({ outcome, receipts: rows }).toEqual({
				outcome: expect.stringMatching(/^(recovered|unmatched)$/),
				receipts: [{ amount: 30_000_000 }],
			});
		}, 60_000);

		test("a verified exact payment whose MSISDN is a C2B v1 SHA-256 hash pays its invoice", async () => {
			const invoice = await seedOpenInvoice(10_000);
			const body = {
				...paybill("QKHASHED01", invoice.number, "100"),
				MSISDN:
					"2b2a5c0e1e4e0b3b6f7d4f2a8c9e1d3f5a7b9c0d2e4f6a8b0c1d3e5f7a9b1c3d",
			};

			const outcome = await settle(body).catch(
				(error: { code?: string; message?: string }) =>
					error.code ?? error.message ?? String(error),
			);

			expect({
				outcome,
				amount_paid: (await moneyState(invoice.id, invoice.customerId))
					.amount_paid,
			}).toEqual({ outcome: "recovered", amount_paid: 10_000 });
		}, 60_000);

		test("a verified exact payment whose MSISDN is masked pays its invoice", async () => {
			const invoice = await seedOpenInvoice(10_000);
			const body = {
				...paybill("QKMASKED01", invoice.number, "100"),
				MSISDN: "2547 ***** 126",
			};

			expect(await settle(body)).toBe("recovered");
			expect(
				(await moneyState(invoice.id, invoice.customerId)).amount_paid,
			).toBe(10_000);
		}, 60_000);
	},
);

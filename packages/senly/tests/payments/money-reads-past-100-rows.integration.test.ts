import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { CollectionMethod, Currency, Price, Product } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { cancelSubscription } from "@/core/api/routes/subscriptions/index";
import { creditableOnPayment } from "@/core/credit-notes/credit-notes";
import { returnAppliedBalance } from "@/core/customer-balance";
import { stripPrefix } from "@/core/db/utils";
import { invoicePaymentTax } from "@/core/invoices/invoice-vat";
import { listPaymentReceipts } from "@/core/payments/credit-payment-receipt";
import { resolveRefundTaxPortion } from "@/core/payments/refund-ledger";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { createSettlementFixture } from "@/test-support/configured-settlement";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { KES_DARAJA } from "@/test-support/ledger-network";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

const { settlementRegistry, settlePurchase, createSettlementDatabase } =
	await createSettlementFixture();
const secret = "test-instance-secret-0123456789abcdef";
const skip = integrationUnavailableReason();
const ROWS = 101;
const DAY_MS = 24 * 60 * 60 * 1000;
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

describe.skipIf(skip !== null)(
	"money reads on objects with more than 100 child rows (real PostgreSQL)",
	() => {
		setDefaultTimeout(120_000);
		let kit: TestDatabase;
		let context: PaymentContext;
		let seq = 0;

		beforeAll(async () => {
			kit = await createSettlementDatabase(() => context, secret);
			context = partialFake<PaymentContext & { requestId: string }>({
				options: { version: "2026-11-26" },
				version: "2026-11-26",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				secret,
				paymentRegistry: settlementRegistry,
				internalAdapter: kit.internalAdapter,
				internalQueues: {
					payment: { add: async (name: string) => ({ id: name }) },
				},
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "money-reads-past-100-rows",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			});
		}, 180_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		const seedCustomer = () => {
			seq += 1;
			return kit.internalAdapter.createCustomer({
				email: `money-reads-${Date.now()}-${seq}@example.com`,
				first_name: "Akinyi",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
		};

		const seedInvoice = async (
			customerId: string,
			fields: {
				status: string;
				total: number;
				tax?: number;
				amountPaid?: number;
				amountCredited?: number;
			},
		) => {
			const id = randomUUID();
			await kit.pool.query(
				`insert into invoices
				   (currency, id, number, customer_id, status, subtotal, tax, total, amount_due, amount_paid,
				    amount_credited, finalized_at, updated_at)
				 values ('KES', $1, $2, $3, $4::invoice_status, $5::bigint, $6::bigint, $5::bigint + $6::bigint, 0, $7, $8, now(), now())`,
				[
					id,
					`INV-M${Date.now().toString(36).toUpperCase()}${(seq += 1)}`,
					stripPrefix(customerId),
					fields.status,
					fields.total - (fields.tax ?? 0),
					fields.tax ?? 0,
					fields.amountPaid ?? 0,
					fields.amountCredited ?? 0,
				],
			);
			return id;
		};

		const seedIntents = async (input: {
			customerId: string;
			invoiceId: string;
			count: number;
			amount: number;
			status: string;
		}): Promise<string[]> => {
			const { rows } = await kit.pool.query<{ id: string }>(
				`insert into payment_intents
				   (currency, id, customer_id, amount, status, invoice_id, completed_at, canceled_at, updated_at)
				 select 'KES', gen_random_uuid(), $1, $2, $3::payment_intent_status, $4,
				        case when $3 = 'SUCCEEDED' then now() end,
				        case when $3 = 'CANCELED' then now() end, now()
				 from generate_series(1, $5)
				 returning id`,
				[
					stripPrefix(input.customerId),
					input.amount,
					input.status,
					input.invoiceId,
					input.count,
				],
			);
			return rows.map((row) => row.id);
		};

		const seedRefunds = (input: {
			customerId: string;
			intentIds: string[];
			amount: number;
			perIntent: number;
		}) =>
			kit.pool.query(
				`insert into refunds (currency, id, payment_intent_id, customer_id, amount, provider, status, succeeded_at, updated_at)
				 select 'KES', gen_random_uuid(), intent_id, $1, $2, 'DARAJA', 'SUCCEEDED', now(), now()
				 from unnest($3::uuid[]) as intent_id, generate_series(1, $4)`,
				[
					stripPrefix(input.customerId),
					input.amount,
					input.intentIds,
					input.perIntent,
				],
			);

		test("VAT already booked on an invoice counts payment intents past the 100th", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedInvoice(customer.id, {
				status: "PAID",
				total: 100_000,
				tax: 16_000,
				amountPaid: 49_000,
				amountCredited: 1_000,
			});
			const intentIds = await seedIntents({
				customerId: customer.id,
				invoiceId,
				count: ROWS,
				amount: 1_000,
				status: "SUCCEEDED",
			});
			await kit.pool.query(
				`insert into ledger_entries (currency, id, entry_group_id, account, direction, amount, source_type, source_id)
				 select 'KES', gen_random_uuid(), gen_random_uuid(), 'VAT_PAYABLE', 'CREDIT', 10, 'payment_intent', intent_id::text
				 from unnest($1::uuid[]) as intent_id`,
				[intentIds],
			);
			const { rows } = await kit.pool.query(
				"select * from invoices where id = $1",
				[invoiceId],
			);

			const tax = await invoicePaymentTax(
				kit.adapter,
				{
					id: invoiceId,
					total: rows[0].total,
					tax: rows[0].tax,
					amount_paid: rows[0].amount_paid,
					amount_credited: rows[0].amount_credited,
					tax_credited: rows[0].tax_credited,
				},
				50_000,
				null,
			);

			expect(tax).toBe(16_000 - ROWS * 10);
		});

		test("refunds of an invoice's payment intents are all counted when voiding past 100 intents", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedInvoice(customer.id, {
				status: "VOID",
				total: ROWS * 100,
				amountPaid: ROWS * 100,
			});
			const intentIds = await seedIntents({
				customerId: customer.id,
				invoiceId,
				count: ROWS,
				amount: 100,
				status: "SUCCEEDED",
			});
			await seedRefunds({
				customerId: customer.id,
				intentIds,
				amount: 10,
				perIntent: 1,
			});

			await returnAppliedBalance(
				kit.internalAdapter,
				kit.adapter,
				{ invoiceId },
				{ apiVersion: "2026-11-26", requestId: "money-reads-void" },
			);

			const { rows } = await kit.pool.query<{ amount: number }>(
				"select amount from customer_balance_transactions where invoice_id = $1 and type = 'INVOICE_VOID_RETURNED'",
				[invoiceId],
			);
			expect(rows.map((row) => row.amount)).toEqual([ROWS * 100 - ROWS * 10]);
		});

		const seedPaidPeriod = async (input: {
			intentAmount: number;
			balanceApplied: number;
		}) => {
			const customer = await seedCustomer();
			const total = input.intentAmount + input.balanceApplied;
			seq += 1;
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Plan ${Date.now()}-${seq}`,
					type: Product.SERVICE,
				}),
			);
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: total,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
			const periodStart = new Date(Date.now() - 10 * DAY_MS);
			const periodEnd = new Date(Date.now() + 20 * DAY_MS);
			await kit.pool.query(
				"update subscriptions set current_period_start = $2, current_period_end = $3 where id = $1",
				[stripPrefix(subscription.id), periodStart, periodEnd],
			);
			const invoiceId = (
				await kit.pool.query<{ id: string }>(
					"select id from invoices where subscription_id = $1",
					[stripPrefix(subscription.id)],
				)
			).rows[0]?.id;
			if (!invoiceId) throw new Error("the subscription has no invoice");
			await kit.pool.query(
				"update invoices set status = 'OPEN', number = coalesce(number, 'T' || substr(replace(id::text, '-', ''), 1, 19)), amount_due = $2, amount_paid = $3, balance_applied = $3, finalized_at = now() where id = $1",
				[invoiceId, input.intentAmount, input.balanceApplied],
			);
			const intent = await kit.internalAdapter.createPaymentIntent({
				customer_id: customer.id,
				amount: input.intentAmount,
				currency: Currency.KES,
				invoice_id: invoiceId,
				phone_number: "+254711222333",
				provider: "daraja",
			});
			await settlePurchase(context, intent);
			const intentId = stripPrefix(intent.id);
			await kit.pool.query(
				`update invoices set status = 'PAID', period_start = $2, period_end = $3, finalized_at = now(),
				   number = coalesce(number, 'T' || substr(replace(id::text, '-', ''), 1, 19)),
				   total = $6, subtotal = $6, amount_paid = $6, amount_due = 0,
				   balance_applied = $5, payment_intent_id = $4
				 where id = $1`,
				[
					invoiceId,
					periodStart,
					periodEnd,
					intentId,
					input.balanceApplied,
					total,
				],
			);
			await seedRefunds({
				customerId: customer.id,
				intentIds: [intentId],
				amount: 100,
				perIntent: ROWS,
			});
			return subscription;
		};

		const cancelNow = async (subscriptionId: string, refund: boolean) => {
			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			const cancel = cancelSubscription(rateLimiters) as DirectEndpoint;
			// SAFETY: passing asResponse: true makes the direct endpoint return a Response.
			const response = (await cancel({
				method: "POST",
				params: { id: subscriptionId },
				body: { cancel_at_period_end: false, prorate: true, refund },
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
					headers: { "idempotency-key": crypto.randomUUID() },
				}),
				asResponse: true,
			})) as Response;
			expect(response.status).toBe(200);
			return response;
		};

		test("net paid on an invoice subtracts every refund past the 100th", async () => {
			const subscription = await seedPaidPeriod({
				intentAmount: ROWS * 100 + 5_000,
				balanceApplied: 0,
			});

			await cancelNow(subscription.id, false);

			const { rows } = await kit.pool.query<{ amount: number }>(
				"select amount from customer_balance_transactions where subscription_id = $1 and type = 'PRORATION_CREDIT'",
				[stripPrefix(subscription.id)],
			);
			expect(rows.map((row) => row.amount)).toEqual([5_000]);
		});

		test("a prorated cancel refund leaves out every refund already issued past the 100th", async () => {
			const subscription = await seedPaidPeriod({
				intentAmount: ROWS * 100 + 5_000,
				balanceApplied: 10_000,
			});

			const response = await cancelNow(subscription.id, true);

			const answer: { proration_refund: { amount: number } | null } =
				await response.json();
			expect(answer.proration_refund?.amount).toBe(5_000);
		});

		test("creditable amount on a payment counts every issued credit note past the 100th", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedInvoice(customer.id, {
				status: "PAID",
				total: ROWS * 100,
				amountPaid: ROWS * 100,
			});
			const [intentId] = await seedIntents({
				customerId: customer.id,
				invoiceId,
				count: 1,
				amount: ROWS * 100,
				status: "SUCCEEDED",
			});
			if (!intentId) throw new Error("no payment intent");
			await kit.pool.query(
				`insert into credit_notes (currency, id, number, invoice_id, customer_id, status, outcome, amount, updated_at)
				 select 'KES', gen_random_uuid(), 'CN-' || n, $1, $2, 'ISSUED', 'CUSTOMER_BALANCE', 100, now()
				 from generate_series(1, $3) as n`,
				[invoiceId, stripPrefix(customer.id), ROWS],
			);

			const creditable = await creditableOnPayment(
				kit.internalAdapter,
				kit.adapter,
				{
					id: intentId,
					customer_id: customer.id,
					amount: ROWS * 100,
					currency: Currency.KES,
					invoice_id: invoiceId,
				},
			);

			expect(creditable).toBe(0);
		});

		test("refund VAT portion counts every credit note movement past the 100th", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedInvoice(customer.id, {
				status: "PAID",
				total: 10_000,
				tax: 1_600,
				amountPaid: 10_000,
			});
			const [intentId] = await seedIntents({
				customerId: customer.id,
				invoiceId,
				count: 1,
				amount: 10_000,
				status: "SUCCEEDED",
			});
			if (!intentId) throw new Error("no payment intent");
			await kit.pool.query(
				`insert into ledger_entries (currency, id, entry_group_id, account, direction, amount, source_type, source_id)
				 values ('KES', gen_random_uuid(), gen_random_uuid(), 'VAT_PAYABLE', 'CREDIT', 1600, 'payment_intent', $1),
				        ('KES', gen_random_uuid(), gen_random_uuid(), 'REVENUE', 'CREDIT', 8400, 'payment_intent', $1)`,
				[intentId],
			);
			await kit.pool.query(
				`with movements as (
				   insert into customer_balance_transactions (currency, id, customer_id, amount, ending_balance, type, invoice_id)
				   select 'KES', gen_random_uuid(), $1, 50, 50, 'CREDIT_NOTE', $2 from generate_series(1, $3)
				   returning id
				 )
				 insert into ledger_entries (currency, id, entry_group_id, account, direction, amount, source_type, source_id)
				 select 'KES', gen_random_uuid(), gen_random_uuid(), leg.account::ledger_account, 'DEBIT', leg.amount,
				        'customer_balance_transaction', movements.id::text
				 from movements, (values ('VAT_PAYABLE', 10), ('REVENUE', 40)) as leg(account, amount)`,
				[stripPrefix(customer.id), invoiceId, ROWS],
			);

			const tax = await resolveRefundTaxPortion(
				{
					...KES_DARAJA,
					id: randomUUID(),
					amount: 10_000 - ROWS * 50,
					payment_intent_id: intentId,
				},
				kit.internalAdapter,
				kit.adapter,
			);

			expect(tax).toBe(1_600 - ROWS * 10);
		});

		test("listing receipts for a customer includes receipts of payment intents past the 100th", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedInvoice(customer.id, {
				status: "PAID",
				total: ROWS * 100,
				amountPaid: ROWS * 100,
			});
			const intentIds = await seedIntents({
				customerId: customer.id,
				invoiceId,
				count: ROWS,
				amount: 100,
				status: "SUCCEEDED",
			});
			await kit.pool.query(
				`insert into payment_receipts
				   (currency, id, provider, provider_transaction_id, payment_reference, amount, provider_transaction_time,
				    payer_phone_number, payment_intent_id, raw,
				    status, status_changes, network, asset_id, asset_amount, account, occurred_at)
				 select 'KES', gen_random_uuid(), 'DARAJA', 'TX' || row_number() over (), 'REF', 100, '20260101000000',
				        '+254700000001', intent_id, '{}'::jsonb,
				        'SETTLED', '[]'::jsonb, 'mpesa', 'KES', 100, '600000', now()
				 from unnest($1::uuid[]) as intent_id`,
				[intentIds],
			);

			const firstPage = await listPaymentReceipts(kit.adapter, {
				customer: stripPrefix(customer.id),
				limit: 100,
			});
			const last = firstPage.data.at(-1);
			if (!last) throw new Error("no receipts listed");
			const secondPage = await listPaymentReceipts(kit.adapter, {
				customer: stripPrefix(customer.id),
				limit: 100,
				starting_after: last.id,
			});

			expect(firstPage.data).toHaveLength(100);
			expect(firstPage.has_more).toBe(true);
			expect(secondPage.data).toHaveLength(1);
		});

		test("the auto-charge decision reads every payment intent on an invoice past the 100th", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedInvoice(customer.id, {
				status: "OPEN",
				total: 10_000,
			});
			await seedIntents({
				customerId: customer.id,
				invoiceId,
				count: ROWS - 1,
				amount: 10_000,
				status: "CANCELED",
			});
			await seedIntents({
				customerId: customer.id,
				invoiceId,
				count: 1,
				amount: 10_000,
				status: "REQUIRES_CONFIRMATION",
			});

			const intents =
				await kit.internalAdapter.findPaymentIntentsByInvoice(invoiceId);

			expect(intents).toHaveLength(ROWS);
		});
	},
);

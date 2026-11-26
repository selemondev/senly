import {
	CollectionMethod,
	Currency,
	InvoiceStatus,
	Price,
	Product,
	ProrationBehavior,
	SubscriptionStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import {
	paymentMethodResponseSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const START = new Date("2030-01-01T00:00:00Z");
const WALLET = "0x52908400098527886E0F7030069857D2E4169EE7";

type Subscription = { id: string; status: string };
type PaymentMethodView = {
	id: string;
	phone_number: string;
	customer_id: string | null;
};
type CustomerView = {
	id: string;
	phone_number: string | null;
	default_payment_method: string | null;
};

describe.skipIf(skip !== null)(
	"wallet payment methods never trigger phone prompts or leak addresses in phone_number (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		let seq = 0;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const nextSeq = () => {
			seq += 1;
			return seq;
		};

		const seedPrice = async (unitAmount: number, productId?: string) => {
			const n = nextSeq();
			const internalAdapter = app.context.internalAdapter;
			const resolvedProductId =
				productId ??
				(
					await internalAdapter.createProduct(
						productCreateRequestSchema.parse({
							name: `Wallet Plan ${n}`,
							type: Product.SERVICE,
						}),
					)
				).id;
			const price = await internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: resolvedProductId,
					unit_amount: unitAmount,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			return { priceId: price.id, productId: resolvedProductId };
		};

		const createWalletCustomer = async (clockId: string) => {
			const n = nextSeq();
			const created = await app.request<CustomerView>("POST", "/customers", {
				email: `wallet-${n}-${crypto.randomUUID().slice(0, 8)}@example.com`,
				first_name: "Amina",
				test_clock_id: clockId,
			});
			expect(created.status, JSON.stringify(created.json)).toBe(201);
			const method = await app.context.internalAdapter.createPaymentMethod({
				customer_id: created.json.id,
				payer: { type: "address", value: WALLET },
				provider: "DARAJA",
			});
			return { customer: created.json, method };
		};

		const activatePaidSubscription = async (subscriptionId: string) => {
			const rawSubId = stripPrefix(subscriptionId);
			await app.database.pool.query(
				`update invoices
				    set status = 'PAID',
				        amount_paid = total,
				        amount_due = 0,
				        paid_at = now(),
				        finalized_at = coalesce(finalized_at, now()),
				        number = coalesce(number, 'W' || substr(replace(id::text, '-', ''), 1, 19))
				  where subscription_id = $1`,
				[rawSubId],
			);
			await app.database.pool.query(
				"update subscriptions set status = 'ACTIVE' where id = $1",
				[rawSubId],
			);
		};

		it("never serves a wallet address in phone_number across payment method and customer reads", async () => {
			const clock = await app.clock("wallet method response", START);
			const { customer, method } = await createWalletCustomer(clock.id);

			expect(method.phone_number).toBe("");
			expect(method.phone_number).not.toContain(WALLET);

			const retrieved = await app.request<PaymentMethodView>(
				"GET",
				`/payment_methods/${method.id}`,
			);
			expect(retrieved.status, JSON.stringify(retrieved.json)).toBe(200);
			expect(retrieved.json.phone_number).toBe("");
			expect(
				paymentMethodResponseSchema.parse(retrieved.json).phone_number,
			).toBe("");

			const listed = await app.request<{ data: PaymentMethodView[] }>(
				"GET",
				`/payment_methods?customer_id=${customer.id}`,
			);
			expect(listed.status, JSON.stringify(listed.json)).toBe(200);
			expect(listed.json.data).toHaveLength(1);
			expect(listed.json.data[0]!.phone_number).toBe("");
			expect(JSON.stringify(listed.json)).not.toContain(WALLET);

			const customerRead = await app.request<CustomerView>(
				"GET",
				`/customers/${customer.id}`,
			);
			expect(customerRead.status, JSON.stringify(customerRead.json)).toBe(200);
			expect(customerRead.json.default_payment_method).toBe(method.id);
			expect(customerRead.json.phone_number).toBeNull();
			expect(JSON.stringify(customerRead.json)).not.toContain(WALLET);
		}, 180_000);

		it("never creates a phone payment intent or sends a phone prompt on initial charge or renewal for a wallet payment method", async () => {
			const clock = await app.clock("wallet renewal no prompt", START);
			const { customer, method } = await createWalletCustomer(clock.id);
			const { priceId } = await seedPrice(150_000);
			const callsBefore = app.safaricomCalls().length;

			const created = await app.request<Subscription>(
				"POST",
				"/subscriptions",
				{
					customer_id: customer.id,
					payment_method_id: method.id,
					items: [{ price_id: priceId, quantity: 1 }],
					collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
				},
			);
			expect(created.status, JSON.stringify(created.json)).toBe(201);
			expect(created.json.status).toBe(SubscriptionStatus.INCOMPLETE);

			const initialIntents = await app.database.pool.query(
				"select id from payment_intents where subscription_id = $1",
				[stripPrefix(created.json.id)],
			);
			expect(initialIntents.rows).toHaveLength(0);
			expect(app.safaricomCalls().length).toBe(callsBefore);

			await activatePaidSubscription(created.json.id);

			await app.advance(clock.id, new Date("2030-02-01T00:00:01Z"));

			const { rows: renewals } = await app.database.pool.query<{
				id: string;
				status: string;
				auto_advance: boolean;
				last_failure_code: string | null;
				payment_intent_id: string | null;
			}>(
				`select id, status, auto_advance, last_failure_code, payment_intent_id
				   from invoices
				  where subscription_id = $1
				    and period_start = $2`,
				[stripPrefix(created.json.id), new Date("2030-02-01T00:00:00Z")],
			);
			expect(renewals).toHaveLength(1);
			expect(renewals[0]).toMatchObject({
				status: InvoiceStatus.OPEN,
				auto_advance: false,
				last_failure_code: "NO_PAYMENT_METHOD",
				payment_intent_id: null,
			});

			const renewalIntents = await app.database.pool.query(
				"select id from payment_intents where subscription_id = $1",
				[stripPrefix(created.json.id)],
			);
			expect(renewalIntents.rows).toHaveLength(0);
			expect(app.safaricomCalls().length).toBe(callsBefore);
		}, 180_000);

		it("never prompts a customer's other phone method when a subscription is pinned to a wallet payment method", async () => {
			const clock = await app.clock("wallet pinned no phone fallback", START);
			const customer = await app.customer(clock.id, "+254708000091");
			const phoneMethod = await app.request<PaymentMethodView>(
				"POST",
				"/payment_methods",
				{
					customer_id: customer.id,
					phone_number: "+254708000092",
					provider: "DARAJA",
				},
			);
			expect(phoneMethod.status, JSON.stringify(phoneMethod.json)).toBe(201);
			const walletMethod =
				await app.context.internalAdapter.createPaymentMethod({
					customer_id: customer.id,
					payer: { type: "address", value: WALLET },
					provider: "DARAJA",
				});
			const { priceId } = await seedPrice(150_000);
			const callsBefore = app.safaricomCalls().length;

			const created = await app.request<Subscription>(
				"POST",
				"/subscriptions",
				{
					customer_id: customer.id,
					payment_method_id: walletMethod.id,
					items: [{ price_id: priceId, quantity: 1 }],
					collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
				},
			);
			expect(created.status, JSON.stringify(created.json)).toBe(201);
			await activatePaidSubscription(created.json.id);

			await app.advance(clock.id, new Date("2030-02-01T00:00:01Z"));

			const { rows: renewals } = await app.database.pool.query<{
				last_failure_code: string | null;
				payment_intent_id: string | null;
			}>(
				`select last_failure_code, payment_intent_id
				   from invoices
				  where subscription_id = $1
				    and period_start = $2`,
				[stripPrefix(created.json.id), new Date("2030-02-01T00:00:00Z")],
			);
			expect(renewals).toEqual([
				{ last_failure_code: "NO_PAYMENT_METHOD", payment_intent_id: null },
			]);
			expect(app.safaricomCalls().length).toBe(callsBefore);
		}, 180_000);

		it("never creates a phone payment intent or sends a phone prompt on update proration for a wallet payment method", async () => {
			const clock = await app.clock("wallet update proration", START);
			const { customer, method } = await createWalletCustomer(clock.id);
			const base = await seedPrice(100_000);
			const pro = await seedPrice(200_000, base.productId);

			const created = await app.request<Subscription>(
				"POST",
				"/subscriptions",
				{
					customer_id: customer.id,
					payment_method_id: method.id,
					items: [{ price_id: base.priceId, quantity: 1 }],
					collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
				},
			);
			expect(created.status, JSON.stringify(created.json)).toBe(201);
			await activatePaidSubscription(created.json.id);

			await app.advance(clock.id, new Date("2030-01-16T00:00:00Z"));
			const callsBefore = app.safaricomCalls().length;

			const updated = await app.request<Subscription>(
				"PUT",
				`/subscriptions/${created.json.id}`,
				{
					items: [{ price_id: pro.priceId, quantity: 1 }],
					proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
				},
			);
			expect(updated.status, JSON.stringify(updated.json)).toBe(200);

			const { rows: prorationInvoices } = await app.database.pool.query<{
				id: string;
				status: string;
				amount_due: number;
				payment_intent_id: string | null;
			}>(
				`select id, status, amount_due::int, payment_intent_id
				   from invoices
				  where subscription_id = $1
				    and proration_purpose = 'update'`,
				[stripPrefix(created.json.id)],
			);
			expect(prorationInvoices).toHaveLength(1);
			expect(prorationInvoices[0]).toMatchObject({
				status: InvoiceStatus.OPEN,
				payment_intent_id: null,
			});
			expect(prorationInvoices[0]!.amount_due).toBeGreaterThan(0);

			await app.waitFor(
				async () =>
					(
						await app.database.pool.query<{
							last_failure_code: string | null;
						}>("select last_failure_code from invoices where id = $1", [
							prorationInvoices[0]!.id,
						])
					).rows[0]?.last_failure_code ?? null,
				(code) => code === "NO_PAYMENT_METHOD",
				10_000,
			);

			const prorationIntents = await app.database.pool.query(
				"select id from payment_intents where subscription_id = $1",
				[stripPrefix(created.json.id)],
			);
			expect(prorationIntents.rows).toHaveLength(0);
			expect(app.safaricomCalls().length).toBe(callsBefore);
		}, 180_000);

		it("never creates a phone payment intent or sends a phone prompt on resume proration for a wallet payment method", async () => {
			const clock = await app.clock("wallet resume proration", START);
			const { customer, method } = await createWalletCustomer(clock.id);
			const { priceId } = await seedPrice(150_000);

			const created = await app.request<Subscription>(
				"POST",
				"/subscriptions",
				{
					customer_id: customer.id,
					payment_method_id: method.id,
					items: [{ price_id: priceId, quantity: 1 }],
					collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
				},
			);
			expect(created.status, JSON.stringify(created.json)).toBe(201);
			await activatePaidSubscription(created.json.id);

			const paused = await app.request<Subscription>(
				"POST",
				`/subscriptions/${created.json.id}/pause`,
				{},
			);
			expect(paused.status, JSON.stringify(paused.json)).toBe(200);
			expect(paused.json.status).toBe(SubscriptionStatus.PAUSED);

			await app.database.pool.query(
				`update subscriptions
				    set current_period_start = $2,
				        current_period_end = $3
				  where id = $1`,
				[
					stripPrefix(created.json.id),
					new Date("2030-01-05T00:00:00Z"),
					new Date("2030-02-05T00:00:00Z"),
				],
			);
			await app.advance(clock.id, new Date("2030-01-20T00:00:00Z"));
			const callsBefore = app.safaricomCalls().length;

			const resumed = await app.request<Subscription>(
				"POST",
				`/subscriptions/${created.json.id}/resume`,
				{ proration_behavior: ProrationBehavior.ALWAYS_INVOICE },
			);
			expect(resumed.status, JSON.stringify(resumed.json)).toBe(200);

			const { rows: resumeInvoices } = await app.database.pool.query<{
				id: string;
				status: string;
				amount_due: number;
				payment_intent_id: string | null;
			}>(
				`select id, status, amount_due::int, payment_intent_id
				   from invoices
				  where subscription_id = $1
				    and proration_purpose = 'resume'`,
				[stripPrefix(created.json.id)],
			);
			expect(resumeInvoices).toHaveLength(1);
			expect(resumeInvoices[0]).toMatchObject({
				status: InvoiceStatus.OPEN,
				payment_intent_id: null,
			});
			expect(resumeInvoices[0]!.amount_due).toBeGreaterThan(0);

			await app.waitFor(
				async () =>
					(
						await app.database.pool.query<{
							last_failure_code: string | null;
						}>("select last_failure_code from invoices where id = $1", [
							resumeInvoices[0]!.id,
						])
					).rows[0]?.last_failure_code ?? null,
				(code) => code === "NO_PAYMENT_METHOD",
				10_000,
			);

			const resumeIntents = await app.database.pool.query(
				"select id from payment_intents where subscription_id = $1",
				[stripPrefix(created.json.id)],
			);
			expect(resumeIntents.rows).toHaveLength(0);
			expect(app.safaricomCalls().length).toBe(callsBefore);
		}, 180_000);
	},
);

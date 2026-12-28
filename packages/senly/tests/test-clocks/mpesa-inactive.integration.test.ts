import { daraja } from "@senly/provider/daraja";
import { simulator } from "@senly/provider/testing";
import {
	BillingInterval,
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
	Price,
	Product,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { fixedClock, runWithClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import { normalizePromptPhone } from "@/core/payments/phone";
import { buildProviderCatalog, promptProvider } from "@/core/providers/catalog";
import { captureProviders } from "@/core/providers/configured";
import { providersStartupLine } from "@/core/providers/startup-line";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	payOpenSubscriptionInvoice,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();

test("implicit prompts use the connected channel outside a clock and the simulator on a clock", () => {
	const mobile = daraja();
	const method = mobile.methods.mpesa;
	if (method?.flow !== "PUSH_PROMPT") throw new Error("Missing mobile channel");
	const connected = {
		phone: {
			...method,
			network: "phone",
			simulation: undefined,
			normalizePhone: () => null,
		},
	};
	const catalog = buildProviderCatalog(
		{
			mode: "test",
			providers: {
				connected: { ...mobile, methods: connected },
				simulated: simulator(mobile),
			},
			transfers: [],
		},
		{ connected },
	);
	expect(promptProvider(Currency.KES, catalog)).toBe("connected");
	expect(
		normalizePromptPhone("+254708000121", Currency.KES, catalog),
	).toBeNull();
	runWithClock(fixedClock("clock_prompt", new Date(0)), () => {
		expect(promptProvider(Currency.KES, catalog)).toBe("simulated");
		expect(promptProvider(Currency.KES, catalog, null)).toBe("connected");
		expect(normalizePromptPhone("+254708000121", Currency.KES, catalog)).toBe(
			"+254708000121",
		);
		const connectedOnly = catalog.filter((entry) => entry.key === "connected");
		expect(() => promptProvider(Currency.KES, connectedOnly)).toThrow(
			"one available provider",
		);
	});
});

test("development-only simulators refuse production even with clocks enabled", () => {
	vi.stubEnv("NODE_ENV", "production");
	try {
		expect(() =>
			captureProviders({
				providers: { mobile: simulator(daraja()) },
				testClocks: true,
			}),
		).toThrow("test clocks");
	} finally {
		vi.unstubAllEnvs();
	}
});
describe.skipIf(skip !== null)(
	"test-clock payments while M-PESA is inactive (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp({
				providers: { mobile: simulator(daraja()) },
			});
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		test("only an explicit development test clock may use a simulated provider", () => {
			const providers = { mobile: simulator(daraja()) };
			expect(() => captureProviders({ providers })).toThrow("test clocks");
			expect(() =>
				captureProviders({ providers, mode: "live", testClocks: true }),
			).toThrow("test clocks");
			expect(app.context.paymentRegistry.configured?.sources).toEqual([]);
			expect(app.context.paymentRegistry.configured?.callbacks).toEqual([]);
			expect(app.context.paymentRegistry.has("mobile", null)).toBe(false);
		});
		test("reports a simulator as an intentional configuration without live payment ports", () => {
			const report = app.context.paymentRegistry.activation!;
			expect(
				providersStartupLine(report, { production: false, studio: false }),
			).toEqual({
				level: "info",
				message: "Payment providers: M-PESA (test clocks only).",
			});
			expect(report.providers[0]).toMatchObject({
				status: "inactive",
				testClockOnly: true,
				callbacks: [],
			});
		});
		test("offers the configured simulator payout limits only on a test clock", () => {
			const registry = app.context.paymentRegistry;
			expect(registry.customerPayout({ testClock: false })).toBeNull();
			expect(registry.customerPayout({ testClock: true })).toMatchObject({
				provider: "mobile",
				currency: "KES",
				step: 100,
				min: 100,
			});
		});
		const seedOpenInvoice = async (clockId: string | null, phone: string) => {
			const internalAdapter = app.context.internalAdapter;
			const customer = await internalAdapter.createCustomer({
				email: `inactive-${crypto.randomUUID().slice(0, 8)}@example.com`,
				first_name: "Akinyi",
				phone_number: phone,
				test_clock_id: clockId ?? undefined,
			});
			const paymentMethod = await internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: phone },
				provider: "mobile",
			});
			const invoice = await internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			await app.database.pool.query(
				`update invoices
				   set status = 'OPEN', number = 'INV-' || substr(md5(id::text), 1, 8), subtotal = 10000, total = 10000, amount_due = 10000,
				       vat_basis='cash', finalized_at = now(), updated_at = now()
				 where id = $1`,
				[stripPrefix(invoice.id)],
			);
			return { invoiceId: invoice.id, paymentMethodId: paymentMethod.id };
		};

		test("the M-PESA callback paths answer 404 while a simulated payment on a test clock still pays the invoice", async () => {
			const callbackRows = async () =>
				(
					await app.database.pool.query<{ route: string }>(
						"select route from provider_callbacks order by created_at, id",
					)
				).rows;
			const before = await callbackRows();

			for (const path of [
				"/providers/mobile/stk",
				"/providers/mobile/c2b/validation",
				"/providers/mobile/c2b/confirmation",
			]) {
				const live = await app.request(
					"POST",
					path,
					{ Body: { stkCallback: { CheckoutRequestID: "ws_CO_1" } } },
					null,
				);
				expect([path, live.status]).toEqual([path, 404]);
			}
			expect(await callbackRows()).toEqual(before);

			const clock = await app.clock("inactive mpesa callback");
			const { invoiceId, paymentMethodId } = await seedOpenInvoice(
				clock.id,
				"+254708000121",
			);
			const paid = await app.request("POST", `/invoices/${invoiceId}/pay`, {
				payment_method_id: paymentMethodId,
			});
			expect(paid.status, JSON.stringify(paid.json)).toBe(200);
			await app.waitFor(
				() => app.context.internalAdapter.findInvoiceById(invoiceId),
				(row) => row?.status === InvoiceStatus.PAID,
			);
			expect(await callbackRows()).toEqual(before);
			expect(
				(
					await app.database.pool.query(
						"select simulated from payment_receipts where payment_intent_id=(select payment_intent_id from invoices where id=$1)",
						[stripPrefix(invoiceId)],
					)
				).rows,
			).toEqual([{ simulated: true }]);
			expect(app.safaricomCalls()).toEqual([]);
		}, 90_000);

		test("an invoice payment on a test clock succeeds through the simulator without a Safaricom call", async () => {
			expect(app.context.paymentRegistry.has("mobile")).toBe(false);
			const clock = await app.clock("inactive mpesa");
			await app.context.internalAdapter.pushTestClockOutcomes(clock.id, [
				{ kind: "payment", network: "mpesa", outcome: "success" },
			]);
			const { invoiceId, paymentMethodId } = await seedOpenInvoice(
				clock.id,
				"+254708000101",
			);

			const paid = await app.request("POST", `/invoices/${invoiceId}/pay`, {
				payment_method_id: paymentMethodId,
			});
			expect(paid.status, JSON.stringify(paid.json)).toBe(200);

			const invoice = await app.waitFor(
				() => app.context.internalAdapter.findInvoiceById(invoiceId),
				(row) => row?.status === InvoiceStatus.PAID,
			);
			expect(invoice?.amount_paid).toBe(10000);
			expect(
				await app.context.internalAdapter.findPaymentIntentById(
					invoice?.payment_intent_id ?? "",
				),
			).toMatchObject({
				status: PaymentIntentStatus.SUCCEEDED,
				test_clock_id: clock.id,
			});
			expect(app.safaricomCalls()).toEqual([]);
		}, 90_000);

		test("a customer can pay the subscription invoice at trial end through the simulator without a Safaricom call", async () => {
			const clock = await app.clock(
				"inactive mpesa renewal",
				new Date("2030-01-01T00:00:00Z"),
			);
			const customer = await app.customer(clock.id, "254708000103");
			const product = await app.request<{ id: string }>("POST", "/products", {
				name: "Pro plan",
				type: Product.SERVICE,
			});
			const price = await app.request<{ id: string }>("POST", "/prices", {
				product_id: product.json.id,
				unit_amount: 25_000,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
			const method = await app.request<{ id: string }>(
				"POST",
				"/payment_methods",
				{ customer_id: customer.id, phone_number: "+254708000103" },
			);
			const subscription = await app.request<{ id: string; status: string }>(
				"POST",
				"/subscriptions",
				{
					customer_id: customer.id,
					items: [{ price_id: price.json.id, quantity: 1 }],
					payment_method_id: method.json.id,
					trial_period_days: 14,
				},
			);
			expect(subscription.json.status, JSON.stringify(subscription.json)).toBe(
				"TRIALING",
			);

			await app.advance(clock.id, new Date("2030-01-15T01:00:00Z"));
			await payOpenSubscriptionInvoice(
				app,
				subscription.json.id,
				method.json.id,
			);

			const invoices = await app.request<{
				data: { status: string; amount_paid: number }[];
			}>("GET", `/invoices?subscription_id=${subscription.json.id}&limit=10`);
			expect(invoices.json.data).toMatchObject([
				{ status: "PAID", amount_paid: 25_000 },
			]);
			expect(app.safaricomCalls()).toEqual([]);
		}, 120_000);

		test("an invoice payment off a test clock is refused with PAYMENT_METHOD_INACTIVE and creates no payment intent", async () => {
			const { invoiceId, paymentMethodId } = await seedOpenInvoice(
				null,
				"+254708000102",
			);

			const refused = await app.request<{ error: { code: string } }>(
				"POST",
				`/invoices/${invoiceId}/pay`,
				{ payment_method_id: paymentMethodId },
			);

			expect([refused.status, refused.json.error.code]).toEqual([
				400,
				"PAYMENT_METHOD_INACTIVE",
			]);
			expect(
				(
					await app.database.pool.query(
						"select id from payment_intents where invoice_id = $1",
						[stripPrefix(invoiceId)],
					)
				).rows,
			).toEqual([]);
			expect(app.safaricomCalls()).toEqual([]);
		}, 90_000);

		const created = async <T>(
			path: string,
			body: Record<
				string,
				| string
				| number
				| { price_id: string; quantity: number }[]
				| { currency: string; max_amount: number }[]
				| string[]
			>,
		): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect([200, 201], `${path}: ${JSON.stringify(result.json)}`).toContain(
				result.status,
			);
			return result.json;
		};

		const refusedInactive = (result: {
			status: number;
			json: { error?: { code: string } } | null;
		}) =>
			expect([result.status, result.json?.error?.code]).toEqual([
				400,
				"PAYMENT_METHOD_INACTIVE",
			]);

		const customerOn = (clockId: string | null, phone: string) =>
			created<{ id: string }>("/customers", {
				email: `inactive-${crypto.randomUUID().slice(0, 8)}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+${phone}`,
				...(clockId && { test_clock_id: clockId }),
			});

		const payLink = async (invoiceId: string, phone: string) =>
			app.request<{ error?: { code: string } }>(
				"POST",
				`/pay/${await app.context.internalAdapter.ensureInvoicePaymentToken(stripPrefix(invoiceId))}`,
				{ phone_number: phone },
			);

		const approvedOrder = async (customerId: string, phone: string) => {
			const product = await created<{ id: string }>("/products", {
				name: `Inactive pack ${crypto.randomUUID().slice(0, 8)}`,
				type: Product.SERVICE,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: 10_000,
				currency: Currency.KES,
				type: Price.ONE_TIME,
			});
			const method = await created<{ id: string }>("/payment_methods", {
				customer_id: customerId,
				phone_number: `+${phone}`,
			});
			const identity = await created<{ id: string }>("/agents/identities", {
				name: `Inactive agent ${crypto.randomUUID().slice(0, 8)}`,
			});
			const policy = await created<{ id: string }>("/agents/policies", {
				agent_identity_id: identity.id,
				name: "Inactive policy",
				allowed_providers: ["mobile"],
				limits: [{ currency: Currency.KES, max_amount: 1_000_000 }],
			});
			const quote = await created<{ id: string }>("/agents/quotes", {
				agent_identity_id: identity.id,
				customer_id: customerId,
				authorization_policy_id: policy.id,
				provider: "mobile",
				line_items: [{ price_id: price.id, quantity: 1 }],
			});
			const order = await created<{ id: string }>("/agents/orders", {
				quote_id: quote.id,
			});
			await created(`/agents/orders/${order.id}/approve`, {
				approved_by_type: "human",
				approved_by_id: "operator-1",
			});
			return { orderId: order.id, methodId: method.id };
		};

		const orderCheckout = (orderId: string, methodId: string) =>
			app.request<{
				order: { payment_intent_id: string | null };
				error?: { code: string };
			}>("POST", `/agents/orders/${orderId}/checkout_session`, {
				payment_method_id: methodId,
				success_url: "/success",
				cancel_url: "/cancel",
			});

		test("a pay-link payment for an invoice on a test clock succeeds through the simulator without a Safaricom call", async () => {
			const clock = await app.clock("inactive pay link");
			const { invoiceId } = await seedOpenInvoice(clock.id, "+254708000111");

			const paid = await payLink(invoiceId, "+254708000111");
			expect(paid.status, JSON.stringify(paid.json)).toBe(202);

			const invoice = await app.waitFor(
				() => app.context.internalAdapter.findInvoiceById(invoiceId),
				(row) => row?.status === InvoiceStatus.PAID,
			);
			expect(invoice?.amount_paid).toBe(10000);
			expect(app.safaricomCalls()).toEqual([]);
		}, 90_000);

		test("a pay-link payment off a test clock is refused with PAYMENT_METHOD_INACTIVE", async () => {
			const { invoiceId } = await seedOpenInvoice(null, "+254708000112");

			refusedInactive(await payLink(invoiceId, "+254708000112"));
			expect(app.safaricomCalls()).toEqual([]);
		}, 90_000);

		test("a portal phone confirmation on a test clock runs through the simulator; off a test clock it is refused", async () => {
			const clock = await app.clock("inactive portal");
			const clocked = await customerOn(clock.id, "254708000113");
			const unclocked = await customerOn(null, "254708000114");
			const confirm = async (customerId: string, phone: string) => {
				const portal = await created<{ token: string }>(
					"/customer_portal/sessions",
					{ customer_id: customerId, expires_in: 3600 },
				);
				return app.request<{
					payment_intent_id: string;
					error?: { code: string };
				}>("POST", `/customer_portal/${portal.token}/payment_methods`, {
					phone_number: phone,
				});
			};

			const started = await confirm(clocked.id, "+254708000115");
			expect(started.status, JSON.stringify(started.json)).toBe(202);
			expect(
				await app.waitFor(
					() =>
						app.context.internalAdapter.findPaymentIntentById(
							started.json.payment_intent_id,
						),
					(row) => row?.status === PaymentIntentStatus.SUCCEEDED,
				),
			).toMatchObject({ test_clock_id: clock.id });

			refusedInactive(await confirm(unclocked.id, "+254708000116"));
			expect(app.safaricomCalls()).toEqual([]);
		}, 90_000);

		test("an agent order and its refund on a test clock run through the simulator; an agent order off a test clock is refused", async () => {
			const clock = await app.clock("inactive agent order");
			const clocked = await customerOn(clock.id, "254708000117");
			const order = await approvedOrder(clocked.id, "254708000117");

			const checkout = await orderCheckout(order.orderId, order.methodId);
			expect([200, 201], JSON.stringify(checkout.json)).toContain(
				checkout.status,
			);
			const intentId = checkout.json.order.payment_intent_id ?? "";
			await created(`/payment_intents/${intentId}/confirm`, {});
			await app.waitFor(
				() => app.context.internalAdapter.findPaymentIntentById(intentId),
				(row) => row?.status === PaymentIntentStatus.SUCCEEDED,
			);

			const refund = await created<{ id: string }>("/refunds", {
				payment_intent_id: intentId,
			});
			await created(`/refunds/${refund.id}/process`, {});
			expect(
				await app.waitFor(
					async () =>
						(
							await app.request<{ status: string }>(
								"GET",
								`/refunds/${refund.id}`,
							)
						).json,
					(row) => row.status === "SUCCEEDED" || row.status === "FAILED",
				),
			).toMatchObject({ status: "SUCCEEDED", amount: 10_000 });

			const unclocked = await customerOn(null, "254708000118");
			const refused = await approvedOrder(unclocked.id, "254708000118");
			refusedInactive(await orderCheckout(refused.orderId, refused.methodId));
			expect(app.safaricomCalls()).toEqual([]);
		}, 120_000);

		test("a payout on a test clock processes through the simulator; off a test clock it is refused", async () => {
			const clock = await app.clock("inactive payout");
			const clocked = await customerOn(clock.id, "254708000119");
			const unclocked = await customerOn(null, "254708000120");
			const payout = (customerId: string) =>
				created<{ id: string }>("/payouts", {
					customer_id: customerId,
					amount: 25_000,
					currency: Currency.KES,
				});

			const sent = await payout(clocked.id);
			const processed = await app.request<{ status: string }>(
				"POST",
				`/payouts/${sent.id}/process`,
				{},
			);
			expect(processed.status, JSON.stringify(processed.json)).toBe(200);
			expect(
				await app.waitFor(
					async () =>
						(
							await app.request<{ status: string }>(
								"GET",
								`/payouts/${sent.id}`,
							)
						).json,
					(row) => row.status === "SUCCEEDED" || row.status === "FAILED",
				),
			).toMatchObject({ status: "SUCCEEDED" });

			const refused = await app.request("POST", "/payouts", {
				customer_id: unclocked.id,
				amount: 25000,
				currency: Currency.KES,
			});
			expect(refused).toMatchObject({
				status: 409,
				json: { error: { code: "PAYMENT_CAPABILITY_UNSUPPORTED" } },
			});
			expect(
				(
					await app.database.pool.query(
						"select id from payouts where customer_id=$1",
						[stripPrefix(unclocked.id)],
					)
				).rows,
			).toEqual([]);
			expect(app.safaricomCalls()).toEqual([]);
		}, 120_000);
	},
);

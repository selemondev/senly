import { randomUUID } from "node:crypto";

import {
	CollectionMethod,
	Currency,
	EventsEnum,
	Model,
	Price,
	Product,
	UsageAggregation,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addPrefix, stripPrefix } from "@/core/db/utils";
import { defaultAmountStep } from "@/core/payments/money-scale";
import { darajaFixtureEnv, testDarajaProvider } from "@/test-support/daraja";
import { payoutBank } from "@/test-support/payout-registry";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const START = new Date("2030-01-01T00:00:00Z");

type ErrorEnvelope = {
	error: {
		code: string;
		param?: string;
		context?: { currency?: string };
	};
};

type CustomerCreateOverrides = {
	phone_number?: string;
	test_clock_id?: string;
};

type ProductCreateOverrides = {
	name?: string;
};

type DiscountPayload = {
	id: string;
	percent_off: number | null;
	amount_off: number | null;
	currency: string | null;
	currency_options?: Record<
		string,
		{
			amount_off: number | null;
			minimum_amount: number;
			maximum_discount_amount: number;
		}
	>;
};

describe.skipIf(skip !== null)(
	"required currency, USD prices/discounts, collection methods, and reporting endpoints (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		let seq = 0;

		beforeAll(async () => {
			const mobile = darajaFixtureEnv();
			app = await createTestClockApp({
				providers: {
					mobile: testDarajaProvider({
						...mobile,
						DARAJA_B2C_SHORT_CODE: mobile.DARAJA_BUSINESS_SHORT_CODE,
					}),
					bank: payoutBank("USD"),
				},
			});
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const createCustomer = async (overrides: CustomerCreateOverrides = {}) => {
			seq += 1;
			const res = await app.request<{
				id: string;
				email: string;
				phone_number: string | null;
				balances: Record<string, number>;
			}>("POST", "/customers", {
				email: `usd-${seq}-${randomUUID().slice(0, 8)}@example.com`,
				first_name: "Ada",
				phone_number: `+25471200${String(seq).padStart(4, "0")}`,
				...overrides,
			});
			expect(res.status, JSON.stringify(res.json)).toBe(201);
			return res.json;
		};

		const createProduct = async (overrides: ProductCreateOverrides = {}) => {
			seq += 1;
			const res = await app.request<{
				id: string;
				default_price_id: string | null;
			}>("POST", "/products", {
				name: `Plan ${seq}`,
				type: Product.SERVICE,
				...overrides,
			});
			expect(res.status, JSON.stringify(res.json)).toBe(201);
			return res.json;
		};

		it("requires currency on every amount-carrying create, lifts int32 unit_amount cap, and keeps KES step 100 / USD step 1", async () => {
			const customer = await createCustomer();
			const product = await createProduct();
			const draftInvoice = await app.request<{ id: string }>(
				"POST",
				"/invoices",
				{
					customer_id: customer.id,
					currency: Currency.KES,
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
				},
			);
			expect(draftInvoice.status, JSON.stringify(draftInvoice.json)).toBe(201);

			const missingCurrencyCases: Array<[string, object]> = [
				[
					"/prices",
					{
						product_id: product.id,
						unit_amount: 10_000,
						type: Price.ONE_TIME,
					},
				],
				[
					"/products",
					{
						name: "Missing default price currency",
						type: Product.SERVICE,
						default_price_data: { unit_amount: 10_000 },
					},
				],
				[
					"/payment_intents",
					{
						customer_id: customer.id,
						amount: 10_000,
					},
				],
				[
					"/invoice_line_items",
					{
						invoice_id: draftInvoice.json.id,
						description: "Line without currency",
						unit_amount: 10_000,
						quantity: 1,
					},
				],
				[
					"/invoices",
					{
						customer_id: customer.id,
						collection_method: CollectionMethod.SEND_INVOICE,
						days_until_due: 7,
					},
				],
				[
					"/payouts",
					{
						customer_id: customer.id,
						amount: 10_000,
					},
				],
				[
					`/customers/${customer.id}/balance_transactions`,
					{
						amount: 10_000,
						description: "Top up without currency",
					},
				],
			];

			for (const [path, body] of missingCurrencyCases) {
				const res = await app.request<ErrorEnvelope>("POST", path, body);
				expect(res.status, `${path}: ${JSON.stringify(res.json)}`).toBe(400);
				expect(res.json.error.code, path).toBe("VALIDATION_ERROR");
			}

			const largeAmount = 3_000_000_000;
			const largePrice = await app.request<{
				id: string;
				currency: string;
				unit_amount: number;
			}>("POST", "/prices", {
				product_id: product.id,
				currency: Currency.USD,
				unit_amount: largeAmount,
				type: Price.ONE_TIME,
			});
			expect(largePrice.status, JSON.stringify(largePrice.json)).toBe(201);
			expect(largePrice.json.currency).toBe("USD");
			expect(largePrice.json.unit_amount).toBe(largeAmount);

			const largeProduct = await app.request<{
				id: string;
				default_price: string | null;
			}>("POST", "/products", {
				name: "Enterprise USD",
				type: Product.SERVICE,
				default_price_data: {
					currency: Currency.USD,
					unit_amount: largeAmount,
				},
			});
			expect(largeProduct.status, JSON.stringify(largeProduct.json)).toBe(201);
			expect(largeProduct.json.default_price).toBeTruthy();

			const usdIntent = await app.request<{
				id: string;
				currency: string;
				amount: number;
			}>("POST", "/payment_intents", {
				customer_id: customer.id,
				currency: Currency.USD,
				amount: 775,
			});
			expect(usdIntent.status, JSON.stringify(usdIntent.json)).toBe(201);
			expect(usdIntent.json.currency).toBe("USD");
			expect(usdIntent.json.amount).toBe(775);

			const usdInvoice = await app.request<{ id: string; currency: string }>(
				"POST",
				"/invoices",
				{
					customer_id: customer.id,
					currency: Currency.USD,
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
				},
			);
			expect(usdInvoice.status, JSON.stringify(usdInvoice.json)).toBe(201);
			expect(usdInvoice.json.currency).toBe("USD");

			const usdLine = await app.request<{
				id: string;
				currency: string;
				unit_amount: number;
			}>("POST", "/invoice_line_items", {
				invoice_id: usdInvoice.json.id,
				description: "USD support",
				unit_amount: 775,
				quantity: 1,
				currency: Currency.USD,
			});
			expect(usdLine.status, JSON.stringify(usdLine.json)).toBe(201);
			expect(usdLine.json.currency).toBe("USD");
			expect(usdLine.json.unit_amount).toBe(775);

			const usdPayout = await app.request<{
				id: string;
				currency: string;
				amount: number;
			}>("POST", "/payouts", {
				customer_id: customer.id,
				currency: Currency.USD,
				amount: 775,
			});
			expect(usdPayout.status, JSON.stringify(usdPayout.json)).toBe(201);
			expect(usdPayout.json.currency).toBe("USD");
			expect(usdPayout.json.amount).toBe(775);

			const kesOffStepPayout = await app.request<ErrorEnvelope>(
				"POST",
				"/payouts",
				{
					customer_id: customer.id,
					currency: Currency.KES,
					amount: 150,
				},
			);
			expect(kesOffStepPayout.status).toBe(400);
			expect(kesOffStepPayout.json.error.code).toBe("PAYOUT_AMOUNT_OFF_STEP");

			expect(defaultAmountStep(Currency.KES)).toBe(100);
			expect(defaultAmountStep(Currency.USD)).toBe(1);
		});

		it("accepts and returns price currency_options and new discount shape without value", async () => {
			const product = await createProduct({ name: "Pro Plan" });
			const createdPrice = await app.request<{
				id: string;
				currency: string;
				unit_amount: number;
				currency_options?: Record<string, { unit_amount: number | null }>;
			}>("POST", "/prices", {
				product_id: product.id,
				currency: Currency.KES,
				unit_amount: 150_000,
				type: Price.RECURRING,
				billing_interval: "MONTH",
				billing_interval_count: 1,
				currency_options: { USD: { unit_amount: 775 } },
			});
			expect(createdPrice.status, JSON.stringify(createdPrice.json)).toBe(201);
			expect(createdPrice.json.currency_options).toEqual({
				USD: { unit_amount: 775 },
			});

			const retrievedPrice = await app.request<typeof createdPrice.json>(
				"GET",
				`/prices/${createdPrice.json.id}`,
			);
			expect(retrievedPrice.status).toBe(200);
			expect(retrievedPrice.json.currency_options).toEqual({
				USD: { unit_amount: 775 },
			});

			const pctDiscount = await app.request<DiscountPayload>(
				"POST",
				"/discounts",
				{
					code: `PCT${randomUUID().slice(0, 6).toUpperCase()}`,
					percent_off: 25,
				},
			);
			expect(pctDiscount.status, JSON.stringify(pctDiscount.json)).toBe(201);
			expect(pctDiscount.json.percent_off).toBe(25);
			expect(pctDiscount.json.amount_off).toBeNull();
			expect(pctDiscount.json.currency).toBeNull();
			expect(pctDiscount.json).not.toHaveProperty("value");

			const fixedDiscount = await app.request<DiscountPayload>(
				"POST",
				"/discounts",
				{
					code: `FIX${randomUUID().slice(0, 6).toUpperCase()}`,
					amount_off: 5_000,
					currency: Currency.KES,
					minimum_amount: 10_000,
					maximum_discount_amount: 5_000,
					currency_options: {
						USD: {
							amount_off: 200,
							minimum_amount: 500,
							maximum_discount_amount: 200,
						},
					},
				},
			);
			expect(fixedDiscount.status, JSON.stringify(fixedDiscount.json)).toBe(
				201,
			);
			expect(fixedDiscount.json.amount_off).toBe(5_000);
			expect(fixedDiscount.json.currency).toBe("KES");
			expect(fixedDiscount.json.currency_options).toEqual({
				USD: {
					amount_off: 200,
					minimum_amount: 500,
					maximum_discount_amount: 200,
				},
			});
			expect(fixedDiscount.json).not.toHaveProperty("value");

			const legacyValueRejected = await app.request<ErrorEnvelope>(
				"POST",
				"/discounts",
				{
					code: `OLD${randomUUID().slice(0, 6).toUpperCase()}`,
					type: "PERCENTAGE",
					value: 15,
				},
			);
			expect(legacyValueRejected.status).toBe(400);
			expect(legacyValueRejected.json.error.code).toBe("VALIDATION_ERROR");

			const fixedNoCurrency = await app.request<ErrorEnvelope>(
				"POST",
				"/discounts",
				{
					code: `NOC${randomUUID().slice(0, 6).toUpperCase()}`,
					amount_off: 500,
				},
			);
			expect(fixedNoCurrency.status).toBe(400);
			expect(fixedNoCurrency.json.error.code).toBe("VALIDATION_ERROR");
		});

		it("resolves price amounts via priceAmountIn across subscriptions, payment links, checkout sessions, invoices, and agent quotes", async () => {
			const customer = await createCustomer();
			const product = await createProduct({ name: "Pro Multi-Currency" });

			const dualRecurring = await app.request<{ id: string }>(
				"POST",
				"/prices",
				{
					product_id: product.id,
					currency: Currency.KES,
					unit_amount: 150_000,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
					currency_options: { USD: { unit_amount: 775 } },
				},
			);
			expect(dualRecurring.status).toBe(201);

			const kesOnlyRecurring = await app.request<{ id: string }>(
				"POST",
				"/prices",
				{
					product_id: product.id,
					currency: Currency.KES,
					unit_amount: 150_000,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				},
			);
			expect(kesOnlyRecurring.status).toBe(201);

			const dualOneTime = await app.request<{ id: string }>("POST", "/prices", {
				product_id: product.id,
				currency: Currency.KES,
				unit_amount: 150_000,
				type: Price.ONE_TIME,
				currency_options: { USD: { unit_amount: 775 } },
			});
			expect(dualOneTime.status).toBe(201);

			const kesOnlyOneTime = await app.request<{ id: string }>(
				"POST",
				"/prices",
				{
					product_id: product.id,
					currency: Currency.KES,
					unit_amount: 150_000,
					type: Price.ONE_TIME,
				},
			);
			expect(kesOnlyOneTime.status).toBe(201);

			const usdSub = await app.request<{ id: string; currency: string }>(
				"POST",
				"/subscriptions",
				{
					customer_id: customer.id,
					currency: Currency.USD,
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
					items: [{ price_id: dualRecurring.json.id, quantity: 1 }],
				},
			);
			expect(usdSub.status, JSON.stringify(usdSub.json)).toBe(201);
			expect(usdSub.json.currency).toBe("USD");
			const subInvoices = await app.request<{
				data: Array<{ currency: string; subtotal: number; total: number }>;
			}>("GET", `/invoices?subscription_id=${usdSub.json.id}`);
			expect(subInvoices.json.data[0]).toMatchObject({
				currency: "USD",
				subtotal: 775,
				total: 775,
			});

			const subMismatch = await app.request<ErrorEnvelope>(
				"POST",
				"/subscriptions",
				{
					customer_id: customer.id,
					currency: Currency.USD,
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
					items: [{ price_id: kesOnlyRecurring.json.id, quantity: 1 }],
				},
			);
			expect(subMismatch.status).toBe(400);
			expect(subMismatch.json.error.code).toBe("CURRENCY_MISMATCH");

			const usdLink = await app.request<{ id: string; currency: string }>(
				"POST",
				"/payment_links",
				{
					mode: "PAYMENT",
					currency: Currency.USD,
					line_items: [{ price_id: dualOneTime.json.id, quantity: 1 }],
					checkout: { base_url: "https://merchant.example.com" },
					success_url: "/success",
					cancel_url: "/cancel",
				},
			);
			expect(usdLink.status, JSON.stringify(usdLink.json)).toBe(201);
			expect(usdLink.json.currency).toBe("USD");

			const linkMismatch = await app.request<ErrorEnvelope>(
				"POST",
				"/payment_links",
				{
					mode: "PAYMENT",
					currency: Currency.USD,
					line_items: [{ price_id: kesOnlyOneTime.json.id, quantity: 1 }],
					checkout: { base_url: "https://merchant.example.com" },
					success_url: "/success",
					cancel_url: "/cancel",
				},
			);
			expect(linkMismatch.status).toBe(400);
			expect(linkMismatch.json.error.code).toBe("CURRENCY_MISMATCH");

			const usdSession = await app.request<{
				id: string;
				currency: string;
				public_token: string;
			}>("POST", "/checkout/sessions", {
				customer_id: customer.id,
				mode: "PAYMENT",
				currency: Currency.USD,
				line_items: [{ price_id: dualOneTime.json.id, quantity: 2 }],
				checkout: { base_url: "https://merchant.example.com" },
				success_url: "/success",
				cancel_url: "/cancel",
			});
			expect(usdSession.status, JSON.stringify(usdSession.json)).toBe(201);
			expect(usdSession.json.currency).toBe("USD");
			const publicSession = await app.request<{
				currency: string;
				amount_total: number;
			}>("GET", `/checkout/sessions/public/${usdSession.json.public_token}`);
			expect(publicSession.status).toBe(200);
			expect(publicSession.json.currency).toBe("USD");
			expect(publicSession.json.amount_total).toBe(1550);

			const sessionMismatch = await app.request<ErrorEnvelope>(
				"POST",
				"/checkout/sessions",
				{
					customer_id: customer.id,
					mode: "PAYMENT",
					currency: Currency.USD,
					line_items: [{ price_id: kesOnlyOneTime.json.id, quantity: 1 }],
					success_url: "/success",
					cancel_url: "/cancel",
				},
			);
			expect(sessionMismatch.status).toBe(400);
			expect(sessionMismatch.json.error.code).toBe("CURRENCY_MISMATCH");

			const usdInvoice = await app.request<{ id: string }>(
				"POST",
				"/invoices",
				{
					customer_id: customer.id,
					currency: Currency.USD,
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
				},
			);
			expect(usdInvoice.status).toBe(201);

			const okLine = await app.request<{ id: string; unit_amount: number }>(
				"POST",
				"/invoice_line_items",
				{
					invoice_id: usdInvoice.json.id,
					price_id: dualOneTime.json.id,
					description: "Pro USD",
					quantity: 1,
					unit_amount: 775,
					currency: Currency.USD,
				},
			);
			expect(okLine.status, JSON.stringify(okLine.json)).toBe(201);

			const badLine = await app.request<ErrorEnvelope>(
				"POST",
				"/invoice_line_items",
				{
					invoice_id: usdInvoice.json.id,
					price_id: kesOnlyOneTime.json.id,
					description: "KES-only price on USD invoice",
					quantity: 1,
					unit_amount: 775,
					currency: Currency.USD,
				},
			);
			expect(badLine.status).toBe(400);
			expect(badLine.json.error.code).toBe("CURRENCY_MISMATCH");

			const identity = await app.request<{ id: string }>(
				"POST",
				"/agents/identities",
				{ name: "USD Buyer Agent" },
			);
			expect(identity.status).toBe(201);
			const policy = await app.request<{
				id: string;
				limits: Array<{ currency: string; max_amount: number }>;
			}>("POST", "/agents/policies", {
				agent_identity_id: identity.json.id,
				name: "KES + USD policy",
				allowed_providers: ["mobile", "bank"],
				limits: [
					{ currency: Currency.KES, max_amount: 200_000 },
					{ currency: Currency.USD, max_amount: 5_000 },
				],
			});
			expect(policy.status, JSON.stringify(policy.json)).toBe(201);
			expect(policy.json.limits).toEqual([
				{ currency: "KES", max_amount: 200_000 },
				{ currency: "USD", max_amount: 5_000 },
			]);

			const usdQuote = await app.request<{
				id: string;
				currency: string;
				total_amount: number;
			}>("POST", "/agents/quotes", {
				agent_identity_id: identity.json.id,
				customer_id: customer.id,
				authorization_policy_id: policy.json.id,
				provider: "bank",
				currency: Currency.USD,
				line_items: [{ price_id: dualOneTime.json.id, quantity: 1 }],
			});
			expect(usdQuote.status, JSON.stringify(usdQuote.json)).toBe(201);
			expect(usdQuote.json.currency).toBe("USD");
			expect(usdQuote.json.total_amount).toBe(775);
		});

		it("rejects removed collection_method values and emits invoice.payment_reminder once per stage on USD SEND_INVOICE renewal", async () => {
			const clock = await app.clock("usd-dunning", START);
			const customer = await createCustomer({
				test_clock_id: clock.id,
				phone_number: "+14155552671",
			});
			const product = await createProduct({ name: "USD SaaS" });
			const usdPrice = await app.request<{ id: string }>("POST", "/prices", {
				product_id: product.id,
				currency: Currency.USD,
				unit_amount: 775,
				type: Price.RECURRING,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			});
			expect(usdPrice.status).toBe(201);

			const refusedSub = await app.request<ErrorEnvelope>(
				"POST",
				"/subscriptions",
				{
					customer_id: customer.id,
					currency: Currency.USD,
					collection_method: "CHARGE_AUTOMATICALLY",
					items: [{ price_id: usdPrice.json.id, quantity: 1 }],
				},
			);
			expect(refusedSub.status).toBe(400);

			const refusedInvoice = await app.request<ErrorEnvelope>(
				"POST",
				"/invoices",
				{
					customer_id: customer.id,
					currency: Currency.USD,
					collection_method: "CHARGE_AUTOMATICALLY",
				},
			);
			expect(refusedInvoice.status).toBe(400);

			const sub = await app.request<{ id: string }>("POST", "/subscriptions", {
				customer_id: customer.id,
				currency: Currency.USD,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				items: [{ price_id: usdPrice.json.id, quantity: 1 }],
			});
			expect(sub.status, JSON.stringify(sub.json)).toBe(201);

			const dayAfterDue = new Date(START.getTime() + 8 * 24 * 60 * 60 * 1000);
			await app.advance(clock.id, dayAfterDue);

			const reminders = await app.waitFor(
				() => app.events(EventsEnum.INVOICE_PAYMENT_REMINDER),
				(rows) => rows.length >= 2,
			);
			const stages = reminders.map(
				(row) => `${String(row.data.stage)}:${String(row.data.attempt)}`,
			);
			expect(new Set(stages).size).toBe(reminders.length);
			await app.advance(clock.id, new Date(dayAfterDue.getTime() + 3_600_000));
			expect(
				await app.events(EventsEnum.INVOICE_PAYMENT_REMINDER),
			).toHaveLength(reminders.length);

			const { rows: attemptRows } = await app.database.pool.query<{
				count: string;
			}>(
				`select count(*)::text as count
				   from payment_attempts pa
				   join payment_intents pi on pi.id = pa.payment_intent_id
				  where pi.customer_id = $1`,
				[stripPrefix(customer.id)],
			);
			expect(Number(attemptRows[0]?.count ?? 0)).toBe(0);
		}, 60_000);

		it("accepts E.164 phone numbers and returns per-currency customer and ledger balances", async () => {
			const customer = await createCustomer({
				phone_number: "+442079460958",
			});
			expect(customer.phone_number).toBe("+442079460958");

			const badPhone = await app.request<ErrorEnvelope>("POST", "/customers", {
				email: `bad-phone-${randomUUID().slice(0, 8)}@example.com`,
				first_name: "Bad",
				phone_number: "not-a-phone",
			});
			expect(badPhone.status).toBe(400);
			expect(badPhone.json.error.code).toBe("VALIDATION_ERROR");

			const kesTx = await app.request(
				"POST",
				`/customers/${customer.id}/balance_transactions`,
				{
					amount: 25_000,
					currency: Currency.KES,
					description: "KES deposit",
				},
			);
			expect(kesTx.status, JSON.stringify(kesTx.json)).toBe(201);

			const usdTx = await app.request(
				"POST",
				`/customers/${customer.id}/balance_transactions`,
				{
					amount: 1_500,
					currency: Currency.USD,
					description: "USD deposit",
				},
			);
			expect(usdTx.status, JSON.stringify(usdTx.json)).toBe(201);

			const retrieved = await app.request<{
				balances: Record<string, number>;
			}>("GET", `/customers/${customer.id}`);
			expect(retrieved.status).toBe(200);
			expect(retrieved.json.balances).toEqual({ KES: 25_000, USD: 1_500 });
			expect(retrieved.json).not.toHaveProperty("balance");

			const ledger = await app.request<{
				data: Array<{
					currency: string;
					account: string;
					debit: number;
					credit: number;
					net: number;
				}>;
			}>("GET", "/ledger/balances");
			expect(ledger.status).toBe(200);
			const currencies = new Set(ledger.json.data.map((row) => row.currency));
			expect(currencies.has("KES")).toBe(true);
			expect(currencies.has("USD")).toBe(true);

			const usdOnlyLedger = await app.request<typeof ledger.json>(
				"GET",
				"/ledger/balances?currency=USD",
			);
			expect(usdOnlyLedger.status).toBe(200);
			expect(usdOnlyLedger.json.data.length).toBeGreaterThan(0);
			expect(
				usdOnlyLedger.json.data.every((row) => row.currency === "USD"),
			).toBe(true);
		});

		it("supports PUT and DELETE reporting values on all five resources with 404 for missing parents and no side effects on totals or ledger", async () => {
			const customer = await createCustomer();
			const invoiceRes = await app.request<{
				id: string;
				total: number;
				amount_due: number;
				reporting: unknown;
			}>("POST", "/invoices", {
				customer_id: customer.id,
				currency: Currency.USD,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			expect(invoiceRes.status).toBe(201);
			const invoiceId = invoiceRes.json.id;

			const lineRes = await app.request("POST", "/invoice_line_items", {
				invoice_id: invoiceId,
				description: "Pro USD",
				quantity: 1,
				unit_amount: 775,
				currency: Currency.USD,
			});
			expect(lineRes.status).toBe(201);

			const piRes = await app.request<{ id: string }>(
				"POST",
				"/payment_intents",
				{
					customer_id: customer.id,
					currency: Currency.USD,
					amount: 775,
				},
			);
			expect(piRes.status).toBe(201);
			const paymentIntentId = piRes.json.id;

			const payoutRes = await app.request<{ id: string }>("POST", "/payouts", {
				customer_id: customer.id,
				currency: Currency.USD,
				amount: 775,
			});
			expect(payoutRes.status).toBe(201);
			const payoutId = payoutRes.json.id;

			const rawCreditNoteId = randomUUID();
			await app.database.pool.query(
				`insert into credit_notes (id, number, invoice_id, customer_id, status, outcome, amount, currency, reason, updated_at)
				 values ($1, $2, $3, $4, 'ISSUED', 'CUSTOMER_BALANCE', 775, 'USD', 'OTHER', now())`,
				[
					rawCreditNoteId,
					`CN-TEST-${randomUUID().slice(0, 8)}`,
					stripPrefix(invoiceId),
					stripPrefix(customer.id),
				],
			);
			const creditNoteId = addPrefix("credit_notes", rawCreditNoteId);

			const rawRefundId = randomUUID();
			await app.database.pool.query(
				`insert into refunds (id, payment_intent_id, customer_id, amount, currency, status, provider, succeeded_at, updated_at)
				 values ($1, $2, $3, 775, 'USD', 'SUCCEEDED', 'bank', now(), now())`,
				[rawRefundId, stripPrefix(paymentIntentId), stripPrefix(customer.id)],
			);
			const refundId = addPrefix("refunds", rawRefundId);

			const reportingPayload = {
				currency: "KES",
				amount: 100_000,
				rate: "129.032258",
				source: "cbk",
				date: "2030-01-01",
			};

			const ledgerBefore = await app.request<{ data: unknown[] }>(
				"GET",
				"/ledger/balances",
			);
			const invoiceBefore = await app.request<{
				total: number;
				amount_due: number;
				reporting: unknown;
			}>("GET", `/invoices/${invoiceId}`);
			expect(invoiceBefore.json.reporting).toBeNull();

			const targets: Array<{
				basePath: string;
				id: string;
				missingId: string;
			}> = [
				{
					basePath: "/invoices",
					id: invoiceId,
					missingId: addPrefix("invoices", randomUUID()),
				},
				{
					basePath: "/credit_notes",
					id: creditNoteId,
					missingId: addPrefix("credit_notes", randomUUID()),
				},
				{
					basePath: "/payment_intents",
					id: paymentIntentId,
					missingId: addPrefix("payment_intents", randomUUID()),
				},
				{
					basePath: "/refunds",
					id: refundId,
					missingId: addPrefix("refunds", randomUUID()),
				},
				{
					basePath: "/payouts",
					id: payoutId,
					missingId: addPrefix("payouts", randomUUID()),
				},
			];

			for (const target of targets) {
				const missingPut = await app.request<ErrorEnvelope>(
					"PUT",
					`${target.basePath}/${target.missingId}/reporting`,
					reportingPayload,
				);
				expect(missingPut.status, target.basePath).toBe(404);

				const missingDelete = await app.request<ErrorEnvelope>(
					"DELETE",
					`${target.basePath}/${target.missingId}/reporting`,
				);
				expect(missingDelete.status, target.basePath).toBe(404);

				const putRes = await app.request<typeof reportingPayload>(
					"PUT",
					`${target.basePath}/${target.id}/reporting`,
					reportingPayload,
				);
				expect(
					putRes.status,
					`${target.basePath}: ${JSON.stringify(putRes.json)}`,
				).toBe(200);
				expect(putRes.json).toEqual(reportingPayload);

				const getAfterPut = await app.request<{ reporting: unknown }>(
					"GET",
					`${target.basePath}/${target.id}`,
				);
				expect(getAfterPut.status, target.basePath).toBe(200);
				expect(getAfterPut.json.reporting).toEqual(reportingPayload);

				const deleteRes = await app.request<{ deleted: boolean }>(
					"DELETE",
					`${target.basePath}/${target.id}/reporting`,
				);
				expect(deleteRes.status, target.basePath).toBe(200);
				expect(deleteRes.json).toEqual({ deleted: true });

				const getAfterDelete = await app.request<{ reporting: unknown }>(
					"GET",
					`${target.basePath}/${target.id}`,
				);
				expect(getAfterDelete.status, target.basePath).toBe(200);
				expect(getAfterDelete.json.reporting).toBeNull();
			}

			const invoiceAfter = await app.request<{
				total: number;
				amount_due: number;
				reporting: unknown;
			}>("GET", `/invoices/${invoiceId}`);
			expect(invoiceAfter.json.total).toBe(invoiceBefore.json.total);
			expect(invoiceAfter.json.amount_due).toBe(invoiceBefore.json.amount_due);

			const ledgerAfter = await app.request<{ data: unknown[] }>(
				"GET",
				"/ledger/balances",
			);
			expect(ledgerAfter.json.data).toEqual(ledgerBefore.json.data);
		});

		it("completes a USD SUBSCRIPTION checkout session as SEND_INVOICE with hydrated item currency_options", async () => {
			const customer = await createCustomer();
			const product = await createProduct({ name: "Checkout USD Sub" });
			const dualRecurring = await app.request<{ id: string }>(
				"POST",
				"/prices",
				{
					product_id: product.id,
					currency: Currency.KES,
					unit_amount: 150_000,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
					currency_options: { USD: { unit_amount: 775 } },
				},
			);
			expect(dualRecurring.status).toBe(201);

			const sessionRes = await app.request<{
				id: string;
				currency: string;
				public_token: string;
			}>("POST", "/checkout/sessions", {
				customer_id: customer.id,
				mode: "SUBSCRIPTION",
				currency: Currency.USD,
				line_items: [{ price_id: dualRecurring.json.id, quantity: 1 }],
				checkout: { base_url: "https://merchant.example.com" },
				success_url: "/success",
				cancel_url: "/cancel",
			});
			expect(sessionRes.status, JSON.stringify(sessionRes.json)).toBe(201);

			const payRes = await app.request<{
				object: string;
				status: string;
				checkout_session_status: string;
			}>(
				"POST",
				`/checkout/sessions/public/${sessionRes.json.public_token}/pay`,
				{},
			);
			expect(payRes.status, JSON.stringify(payRes.json)).toBe(200);
			expect(payRes.json).toEqual({
				object: "payment_attempt",
				status: "not_required",
				checkout_session_status: "COMPLETE",
			});

			const completedSession = await app.request<{
				status: string;
				subscription_id: string | null;
			}>("GET", `/checkout/sessions/${sessionRes.json.id}`);
			expect(completedSession.status).toBe(200);
			expect(completedSession.json.status).toBe("COMPLETE");
			expect(completedSession.json.subscription_id).toBeTruthy();

			const sub = await app.request<{
				id: string;
				currency: string;
				collection_method: string;
				payment_method_id: string | null;
				items: Array<{
					price: {
						currency_options?: Record<string, { unit_amount: number | null }>;
					};
				}>;
			}>("GET", `/subscriptions/${completedSession.json.subscription_id}`);
			expect(sub.status).toBe(200);
			expect(sub.json.currency).toBe("USD");
			expect(sub.json.collection_method).toBe("SEND_INVOICE");
			expect(sub.json.payment_method_id).toBeNull();
			expect(sub.json.items[0]?.price.currency_options).toEqual({
				USD: { unit_amount: 775 },
			});

			const invoices = await app.request<{
				data: Array<{ status: string; currency: string; total: number }>;
			}>("GET", `/invoices?subscription_id=${sub.json.id}`);
			expect(invoices.json.data[0]).toMatchObject({
				status: "OPEN",
				currency: "USD",
				total: 775,
			});
		});

		it("validates discounts against subscription.currency on PUT /subscriptions/:id and emits USD on subscription reminders", async () => {
			const clock = await app.clock("usd-reminder-currency", START);
			const customer = await createCustomer({ test_clock_id: clock.id });
			const product = await createProduct({ name: "USD Reminder Plan" });
			const dualRecurring = await app.request<{ id: string }>(
				"POST",
				"/prices",
				{
					product_id: product.id,
					currency: Currency.KES,
					unit_amount: 150_000,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
					currency_options: { USD: { unit_amount: 775 } },
				},
			);
			expect(dualRecurring.status).toBe(201);

			const usdDiscount = await app.request<{ id: string }>(
				"POST",
				"/discounts",
				{
					code: `USDONLY${randomUUID().slice(0, 6).toUpperCase()}`,
					amount_off: 100,
					currency: Currency.USD,
					applies_to_all_products: true,
					applies_to_all_prices: true,
				},
			);
			expect(usdDiscount.status).toBe(201);

			const kesDiscount = await app.request<{ id: string }>(
				"POST",
				"/discounts",
				{
					code: `KESONLY${randomUUID().slice(0, 6).toUpperCase()}`,
					amount_off: 10_000,
					currency: Currency.KES,
					applies_to_all_products: true,
					applies_to_all_prices: true,
				},
			);
			expect(kesDiscount.status).toBe(201);

			const subRes = await app.request<{ id: string }>(
				"POST",
				"/subscriptions",
				{
					customer_id: customer.id,
					currency: Currency.USD,
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
					trial_period_days: 7,
					items: [{ price_id: dualRecurring.json.id, quantity: 1 }],
				},
			);
			expect(subRes.status, JSON.stringify(subRes.json)).toBe(201);

			const attachKes = await app.request<ErrorEnvelope>(
				"PUT",
				`/subscriptions/${subRes.json.id}`,
				{ discount_id: kesDiscount.json.id },
			);
			expect(attachKes.status).toBe(400);
			expect(attachKes.json.error.code).toBe("CURRENCY_MISMATCH");

			const attachUsd = await app.request<{ discount_id: string | null }>(
				"PUT",
				`/subscriptions/${subRes.json.id}`,
				{ discount_id: usdDiscount.json.id },
			);
			expect(attachUsd.status, JSON.stringify(attachUsd.json)).toBe(200);
			expect(attachUsd.json.discount_id).toBe(usdDiscount.json.id);

			await app.advance(
				clock.id,
				new Date(START.getTime() + 5 * 24 * 60 * 60 * 1000),
			);
			const trialReminders = await app.waitFor(
				() => app.events(EventsEnum.SUBSCRIPTION_TRIAL_WILL_END),
				(rows) =>
					rows.some((row) => row.object_id === stripPrefix(subRes.json.id)),
			);
			const match = trialReminders.find(
				(row) => row.object_id === stripPrefix(subRes.json.id),
			);
			expect(match?.data.currency).toBe("USD");
		}, 60_000);

		it("enforces price currency_options invariants on PUT /prices/:id and default_price_data", async () => {
			const product = await createProduct({ name: "Option Invariants" });

			const flatPrice = await app.request<{ id: string }>("POST", "/prices", {
				product_id: product.id,
				currency: Currency.KES,
				unit_amount: 10_000,
				type: Price.ONE_TIME,
			});
			expect(flatPrice.status).toBe(201);

			const tieredPrice = await app.request<{ id: string }>("POST", "/prices", {
				product_id: product.id,
				currency: Currency.KES,
				type: Price.RECURRING,
				pricing_model: Model.TIERED,
				usage_aggregation: UsageAggregation.SUM,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			});
			expect(tieredPrice.status, JSON.stringify(tieredPrice.json)).toBe(201);

			const flatMissingUnit = await app.request<ErrorEnvelope>(
				"PUT",
				`/prices/${flatPrice.json.id}`,
				{ currency_options: { USD: {} } },
			);
			expect(flatMissingUnit.status).toBe(400);
			expect(flatMissingUnit.json.error.code).toBe("VALIDATION_ERROR");

			const flatThreshold = await app.request<ErrorEnvelope>(
				"PUT",
				`/prices/${flatPrice.json.id}`,
				{
					currency_options: {
						USD: { unit_amount: 500, billing_thresholds: { amount_gte: 1000 } },
					},
				},
			);
			expect(flatThreshold.status).toBe(400);

			const tieredWithUnit = await app.request<ErrorEnvelope>(
				"PUT",
				`/prices/${tieredPrice.json.id}`,
				{ currency_options: { USD: { unit_amount: 500 } } },
			);
			expect(tieredWithUnit.status).toBe(400);
			expect(tieredWithUnit.json.error.code).toBe("VALIDATION_ERROR");

			const defaultPriceMissingUnit = await app.request<ErrorEnvelope>(
				"POST",
				"/products",
				{
					name: "Bad default price option",
					type: Product.SERVICE,
					default_price_data: {
						currency: Currency.KES,
						unit_amount: 10_000,
						currency_options: { USD: {} },
					},
				},
			);
			expect(defaultPriceMissingUnit.status).toBe(400);
			expect(defaultPriceMissingUnit.json.error.code).toBe("VALIDATION_ERROR");

			const defaultPriceNonMeteredThreshold = await app.request<ErrorEnvelope>(
				"POST",
				"/products",
				{
					name: "Bad default price threshold",
					type: Product.SERVICE,
					default_price_data: {
						currency: Currency.KES,
						unit_amount: 10_000,
						currency_options: {
							USD: {
								unit_amount: 500,
								billing_thresholds: { amount_gte: 1000 },
							},
						},
					},
				},
			);
			expect(defaultPriceNonMeteredThreshold.status).toBe(400);
			expect(defaultPriceNonMeteredThreshold.json.error.code).toBe(
				"VALIDATION_ERROR",
			);
		});
	},
);

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
	CheckoutSessionStatus,
	CollectionMethod,
	Currency,
	EventsEnum,
	InvoiceStatus,
	PaymentIntentStatus,
	Price,
	Product,
	SubscriptionStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as z from "zod";

import { withTrackedDiscountRedemptionIds } from "@/core/checkout/alternate-currencies";
import { stripPrefix } from "@/core/db/utils";
import { CheckoutSessionPublicResponseSchema } from "@/core/schemas";
import type { JsonValue } from "@/core/utils/metadata";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	testClockUnavailable,
	WEBHOOK_URL,
} from "@/test-support/test-clock-harness";

import { createClockBillingApp } from "../../../subscriptions/clock-prompts";

const skip = testClockUnavailable();
const START = new Date("2030-01-01T00:00:00Z");

type Session = {
	id: string;
	status: string;
	currency: string;
	alternate_currencies: string[];
	public_token: string;
	payment_intent_id: string | null;
	subscription_id: string | null;
	test_clock_id: string | null;
};

type PublicSession = {
	id: string;
	status: string;
	currency: string | null;
	alternate_currencies: string[];
	public_token: string;
	amount_subtotal: number;
	amount_discount: number;
	amount_tax: number;
	amount_total: number;
	discounts: Array<{
		code: string;
		type: string;
		percent_off: number | null;
		amount_off: number | null;
		amount: number;
	}>;
	line_items: Array<{
		price_id: string;
		unit_amount: number | null;
		amount: number;
		discount_amount: number;
		tax_amount: number;
	}>;
};

type ErrorBody = {
	error: {
		code: string;
		message: string;
		context?: {
			reason?: string;
			max_switches?: number;
			switch_count?: number;
			currency?: string;
		};
	};
};

describe.skipIf(skip !== null)(
	"POST /checkout/sessions/public/:token/currency (#1585 + #1641)",
	() => {
		let app: TestClockApp;
		let seq = 0;

		beforeAll(async () => {
			app = await createClockBillingApp();
			const endpoint = await app.request("POST", "/webhook-endpoints", {
				url: WEBHOOK_URL,
				enabled_events: [
					EventsEnum.CHECKOUT_SESSION_UPDATED,
					EventsEnum.CHECKOUT_SESSION_COMPLETED,
					EventsEnum.PAYMENT_INTENT_CANCELED,
				],
				api_version: DEFAULT_VERSION,
			});
			expect(endpoint.status, JSON.stringify(endpoint.json)).toBe(201);
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const created = async <T extends { id: string }>(
			path: string,
			body: JsonValue,
		): Promise<T> => {
			const res = await app.request<T>("POST", path, body);
			expect(
				[200, 201],
				`${path}: ${res.status} ${JSON.stringify(res.json)}`,
			).toContain(res.status);
			return res.json;
		};

		type PriceCreateBody = {
			product_id: string;
			currency: Currency;
			unit_amount: number;
			type: Price;
			billing_interval?: "MONTH";
			billing_interval_count?: number;
			currency_options?: { USD: { unit_amount: number } };
		};

		const makeFixture = async ({
			mode = "PAYMENT",
			withUsdOption = true,
			kesAmount = 100_000,
			usdAmount = 775,
		}: {
			mode?: "PAYMENT" | "SUBSCRIPTION";
			withUsdOption?: boolean;
			kesAmount?: number;
			usdAmount?: number;
		} = {}) => {
			seq += 1;
			const clock = await app.clock(`currency switch ${seq}`, START);
			const customer = await app.customer(
				clock.id,
				`25471300${String(seq).padStart(4, "0")}`,
			);
			const product = await created<{ id: string }>("/products", {
				name: `Pro Plan ${seq}`,
				type: Product.SERVICE,
			});
			const priceBody: PriceCreateBody =
				mode === "PAYMENT"
					? {
							product_id: product.id,
							currency: Currency.KES,
							unit_amount: kesAmount,
							type: Price.ONE_TIME,
						}
					: {
							product_id: product.id,
							currency: Currency.KES,
							unit_amount: kesAmount,
							type: Price.RECURRING,
							billing_interval: "MONTH",
							billing_interval_count: 1,
						};
			if (withUsdOption) {
				priceBody.currency_options = { USD: { unit_amount: usdAmount } };
			}
			const price = await created<{ id: string }>("/prices", priceBody);
			return { clock, customer, product, price };
		};

		it("#1585 AC 1 + creation refusal: exposes alternate_currencies with/without USD option and refuses mixed currencies without currency param", async () => {
			const withOption = await makeFixture({ withUsdOption: true });
			const withoutOption = await makeFixture({ withUsdOption: false });

			const sessionWithUsd = await created<Session>("/checkout/sessions", {
				mode: "PAYMENT",
				customer_id: withOption.customer.id,
				line_items: [{ price_id: withOption.price.id, quantity: 1 }],
				success_url: "/thanks",
				cancel_url: "/cancel",
				checkout: { base_url: "https://shop.example.co.ke" },
			});
			expect(sessionWithUsd.currency).toBe("KES");
			expect(sessionWithUsd.alternate_currencies).toEqual(["USD"]);

			const publicWithUsd = await app.request<PublicSession>(
				"GET",
				`/checkout/sessions/public/${sessionWithUsd.public_token}`,
			);
			expect(publicWithUsd.status).toBe(200);
			expect(publicWithUsd.json.currency).toBe("KES");
			expect(publicWithUsd.json.alternate_currencies).toEqual(["USD"]);

			const sessionWithoutUsd = await created<Session>("/checkout/sessions", {
				mode: "PAYMENT",
				customer_id: withoutOption.customer.id,
				line_items: [{ price_id: withoutOption.price.id, quantity: 1 }],
				success_url: "/thanks",
				cancel_url: "/cancel",
				checkout: { base_url: "https://shop.example.co.ke" },
			});
			expect(sessionWithoutUsd.currency).toBe("KES");
			expect(sessionWithoutUsd.alternate_currencies).toEqual([]);

			const usdOnlyPrice = await created<{ id: string }>("/prices", {
				product_id: withOption.product.id,
				currency: Currency.USD,
				unit_amount: 500,
				type: Price.ONE_TIME,
				currency_options: { KES: { unit_amount: 65_000 } },
			});
			const mixedWithoutCurrency = await app.request<ErrorBody>(
				"POST",
				"/checkout/sessions",
				{
					mode: "PAYMENT",
					customer_id: withOption.customer.id,
					line_items: [
						{ price_id: withOption.price.id, quantity: 1 },
						{ price_id: usdOnlyPrice.id, quantity: 1 },
					],
					success_url: "/thanks",
					cancel_url: "/cancel",
				},
			);
			expect(mixedWithoutCurrency.status).toBe(400);
			expect(mixedWithoutCurrency.json.error.code).toBe("CURRENCY_MISMATCH");
		});

		it("#1585 AC 2 & AC 8: switches to USD with SAVE10 applied in USD, cancels old KES intent, creates new USD intent, and returns no-store single-currency totals", async () => {
			const fixture = await makeFixture({
				kesAmount: 100_000,
				usdAmount: 775,
			});
			const save10 = await created<{ id: string; code: string }>("/discounts", {
				code: `SAVE10_${seq}`,
				name: "Save 10%",
				type: "PERCENTAGE",
				percent_off: 10,
			});

			const session = await created<Session>("/checkout/sessions", {
				mode: "PAYMENT",
				customer_id: fixture.customer.id,
				line_items: [{ price_id: fixture.price.id, quantity: 1 }],
				discounts: [{ discount_id: save10.id }],
				success_url: "/thanks",
				cancel_url: "/cancel",
				checkout: { base_url: "https://shop.example.co.ke" },
			});
			expect(session.currency).toBe("KES");
			expect(session.alternate_currencies).toEqual(["USD"]);

			const oldKesIntent =
				await app.context.internalAdapter.createPaymentIntent({
					amount: 90_000,
					currency: Currency.KES,
					customer_id: fixture.customer.id,
					metadata: { checkout_session_id: session.id },
				});
			await app.context.internalAdapter.updateCheckoutSession(session.id, {
				payment_intent_id: oldKesIntent.id,
			});

			const switchedRes = await app.senly.handler(
				new Request(
					`https://merchant.example/api/billing/checkout/sessions/public/${session.public_token}/currency`,
					{
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ currency: "USD" }),
					},
				),
			);
			const rawSwitched = z.looseObject({}).parse(await switchedRes.json());
			for (const forbidden of [
				"customer_id",
				"customer_email",
				"payment_intent_id",
				"test_clock_id",
				"metadata",
				"payer",
			]) {
				expect(forbidden in rawSwitched).toBe(false);
			}
			const switched = {
				status: switchedRes.status,
				headers: switchedRes.headers,
				json: CheckoutSessionPublicResponseSchema.parse(rawSwitched),
			};
			expect(switched.status, JSON.stringify(switched.json)).toBe(200);
			expect(switched.headers.get("Cache-Control")).toContain("no-store");
			expect(switched.json.currency).toBe("USD");
			expect(switched.json.alternate_currencies).toEqual(["KES"]);
			expect(switched.json.amount_subtotal).toBe(775);
			expect(switched.json.amount_discount).toBe(77);
			expect(switched.json.amount_tax).toBe(0);
			expect(switched.json.amount_total).toBe(698);
			expect(switched.json.discounts).toEqual([
				expect.objectContaining({
					code: save10.code,
					type: "PERCENTAGE",
					percent_off: 10,
					amount: 77,
				}),
			]);
			expect(JSON.stringify(switched.json)).not.toContain("100000");
			expect(JSON.stringify(switched.json)).not.toContain("90000");

			const oldIntentAfter =
				await app.context.internalAdapter.findPaymentIntentById(
					oldKesIntent.id,
				);
			expect(oldIntentAfter?.status).toBe(PaymentIntentStatus.CANCELED);
			expect(oldIntentAfter?.metadata?.cancellation_reason).toBe(
				"currency_switched",
			);

			const refreshed = await app.request<Session>(
				"GET",
				`/checkout/sessions/${session.id}`,
			);
			expect(refreshed.json.currency).toBe("USD");
			expect(refreshed.json.payment_intent_id).toBeTruthy();
			expect(refreshed.json.payment_intent_id).not.toBe(oldKesIntent.id);

			const newUsdIntent =
				await app.context.internalAdapter.findPaymentIntentById(
					refreshed.json.payment_intent_id!,
				);
			expect(newUsdIntent?.status).toBe(
				PaymentIntentStatus.REQUIRES_CONFIRMATION,
			);
			expect(newUsdIntent?.currency).toBe("USD");
			expect(newUsdIntent?.amount).toBe(698);

			const sameCurrency = await app.request<PublicSession>(
				"POST",
				`/checkout/sessions/public/${session.public_token}/currency`,
				{ currency: "USD" },
			);
			expect(sameCurrency.status).toBe(200);
			const afterNoop = await app.request<Session>(
				"GET",
				`/checkout/sessions/${session.id}`,
			);
			expect(afterNoop.json.payment_intent_id).toBe(
				refreshed.json.payment_intent_id,
			);
		});

		it("#1585 AC 3: KES-only fixed discount or unmet USD minimum_amount removes USD from alternate_currencies and refuses switch with CURRENCY_MISMATCH", async () => {
			const fixture = await makeFixture({
				kesAmount: 100_000,
				usdAmount: 775,
			});
			const kesOnlyDiscount = await created<{ id: string }>("/discounts", {
				code: `KESONLY_${seq}`,
				name: "KES 200 off",
				type: "FIXED_AMOUNT",
				amount_off: 20_000,
				currency: Currency.KES,
			});

			const session = await created<Session>("/checkout/sessions", {
				mode: "PAYMENT",
				customer_id: fixture.customer.id,
				line_items: [{ price_id: fixture.price.id, quantity: 1 }],
				discounts: [{ discount_id: kesOnlyDiscount.id }],
				success_url: "/thanks",
				cancel_url: "/cancel",
				checkout: { base_url: "https://shop.example.co.ke" },
			});
			expect(session.alternate_currencies).toEqual([]);

			const refused = await app.request<ErrorBody>(
				"POST",
				`/checkout/sessions/public/${session.public_token}/currency`,
				{ currency: "USD" },
			);
			expect(refused.status).toBe(400);
			expect(refused.json.error.code).toBe("CURRENCY_MISMATCH");

			const highMinUsdDiscount = await created<{ id: string }>("/discounts", {
				code: `HIGHMIN_${seq}`,
				name: "High USD min",
				type: "FIXED_AMOUNT",
				amount_off: 10_000,
				currency: Currency.KES,
				minimum_amount: 50_000,
				currency_options: {
					USD: { amount_off: 100, minimum_amount: 1000 },
				},
			});
			const minSession = await created<Session>("/checkout/sessions", {
				mode: "PAYMENT",
				customer_id: fixture.customer.id,
				line_items: [{ price_id: fixture.price.id, quantity: 1 }],
				discounts: [{ discount_id: highMinUsdDiscount.id }],
				success_url: "/thanks",
				cancel_url: "/cancel",
				checkout: { base_url: "https://shop.example.co.ke" },
			});
			expect(minSession.alternate_currencies).toEqual([]);
			const refusedMin = await app.request<ErrorBody>(
				"POST",
				`/checkout/sessions/public/${minSession.public_token}/currency`,
				{ currency: "USD" },
			);
			expect(refusedMin.status).toBe(400);
			expect(refusedMin.json.error.code).toBe("CURRENCY_MISMATCH");
		});

		it("#1585 AC 4: refuses switch with 409 transaction_in_progress once an attempt has a receipt", async () => {
			const fixture = await makeFixture();
			const session = await created<Session>("/checkout/sessions", {
				mode: "PAYMENT",
				customer_id: fixture.customer.id,
				line_items: [{ price_id: fixture.price.id, quantity: 1 }],
				success_url: "/thanks",
				cancel_url: "/cancel",
				checkout: { base_url: "https://shop.example.co.ke" },
			});
			const intent = await app.context.internalAdapter.createPaymentIntent({
				amount: 100_000,
				currency: Currency.KES,
				customer_id: fixture.customer.id,
				metadata: { checkout_session_id: session.id },
			});
			await app.context.internalAdapter.updateCheckoutSession(session.id, {
				payment_intent_id: intent.id,
			});

			const receipt = await app.context.internalAdapter.createPaymentReceipt({
				provider: "daraja",
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "100000",
				provider_transaction_id: `RCPT_AC4_${seq}`,
				payment_reference: intent.id,
				amount: 100_000,
				currency: Currency.KES,
				provider_transaction_time: "20300101000000",
				occurred_at: Math.floor(START.getTime() / 1000),
				account: "simulation:daraja",
				payer_phone_number: "254708000001",
				normalized_payer_phone_number: "254708000001",
				payer_is_masked: false,
				raw: {},
			});
			await app.context.internalAdapter.createPaymentAttempt({
				payment_intent_id: intent.id,
				provider: "daraja",
				network: "mpesa",
				account: "simulation:daraja",
				flow: "PAYER_TRANSFER",
				status: "PENDING",
				amount: 100_000,
				currency: Currency.KES,
				asset_id: "KES",
				asset_symbol: "KES",
				asset_decimals: 2,
				asset_unit: Currency.KES,
				asset_amount: 100_000n,
				receipt_id: receipt.id,
			});

			const refused = await app.request<ErrorBody>(
				"POST",
				`/checkout/sessions/public/${session.public_token}/currency`,
				{ currency: "USD" },
			);
			expect(refused.status).toBe(409);
			expect(refused.json.error.code).toBe("transaction_in_progress");
		});

		it("#1585 AC 5: refuses switch with 409 transaction_in_progress while a PUSH_PROMPT attempt is STARTED, PENDING, or OUTCOME_UNKNOWN, and refuses closed sessions with 410", async () => {
			for (const status of ["STARTED", "PENDING", "OUTCOME_UNKNOWN"] as const) {
				const fixture = await makeFixture();
				const session = await created<Session>("/checkout/sessions", {
					mode: "PAYMENT",
					customer_id: fixture.customer.id,
					line_items: [{ price_id: fixture.price.id, quantity: 1 }],
					success_url: "/thanks",
					cancel_url: "/cancel",
					checkout: { base_url: "https://shop.example.co.ke" },
				});
				const intent = await app.context.internalAdapter.createPaymentIntent({
					amount: 100_000,
					currency: Currency.KES,
					customer_id: fixture.customer.id,
					metadata: { checkout_session_id: session.id },
				});
				await app.context.internalAdapter.updateCheckoutSession(session.id, {
					payment_intent_id: intent.id,
				});
				await app.context.internalAdapter.createPaymentAttempt({
					payment_intent_id: intent.id,
					provider: "daraja",
					network: "mpesa",
					account: "simulation:daraja",
					flow: "PUSH_PROMPT",
					status,
					amount: 100_000,
					currency: Currency.KES,
					asset_id: "KES",
					asset_symbol: "KES",
					asset_decimals: 2,
					asset_unit: Currency.KES,
					asset_amount: 100_000n,
				});

				const refused = await app.request<ErrorBody>(
					"POST",
					`/checkout/sessions/public/${session.public_token}/currency`,
					{ currency: "USD" },
				);
				expect(refused.status, `status ${status}`).toBe(409);
				expect(refused.json.error.code).toBe("transaction_in_progress");
			}

			const expiredFixture = await makeFixture();
			const toExpire = await created<Session>("/checkout/sessions", {
				mode: "PAYMENT",
				customer_id: expiredFixture.customer.id,
				line_items: [{ price_id: expiredFixture.price.id, quantity: 1 }],
				success_url: "/thanks",
				cancel_url: "/cancel",
				checkout: { base_url: "https://shop.example.co.ke" },
			});
			const expiredRes = await app.request(
				"POST",
				`/checkout/sessions/${toExpire.id}/expire`,
				{},
			);
			expect(expiredRes.status).toBe(200);
			const switchExpired = await app.request<ErrorBody>(
				"POST",
				`/checkout/sessions/public/${toExpire.public_token}/currency`,
				{ currency: "USD" },
			);
			expect(switchExpired.status).toBe(410);
			expect(switchExpired.json.error.code).toBe(
				"CHECKOUT_SESSION_NOT_PAYABLE",
			);
		});

		it("#1585 AC 6: supersedes receipt-less PAYER_TRANSFER attempt and keeps its payment_attempt_match_keys quarantined", async () => {
			const fixture = await makeFixture();
			const session = await created<Session>("/checkout/sessions", {
				mode: "PAYMENT",
				customer_id: fixture.customer.id,
				line_items: [{ price_id: fixture.price.id, quantity: 1 }],
				success_url: "/thanks",
				cancel_url: "/cancel",
				checkout: { base_url: "https://shop.example.co.ke" },
			});
			const oldIntent = await app.context.internalAdapter.createPaymentIntent({
				amount: 100_000,
				currency: Currency.KES,
				customer_id: fixture.customer.id,
				metadata: { checkout_session_id: session.id },
			});
			await app.context.internalAdapter.updateCheckoutSession(session.id, {
				payment_intent_id: oldIntent.id,
			});

			const transferAttempt =
				await app.context.internalAdapter.createPaymentAttempt({
					payment_intent_id: oldIntent.id,
					provider: "daraja",
					network: "mpesa",
					account: "simulation:daraja",
					flow: "PAYER_TRANSFER",
					status: "PENDING",
					amount: 100_000,
					currency: Currency.KES,
					asset_id: "KES",
					asset_symbol: "KES",
					asset_decimals: 2,
					asset_unit: Currency.KES,
					asset_amount: 100_000n,
				});
			const matchKey = `REF_AC6_${seq}`;
			const heldKey =
				await app.context.internalAdapter.createPaymentAttemptMatchKey({
					attempt_id: transferAttempt.id,
					provider: "daraja",
					network: "mpesa",
					match_key: matchKey,
				});

			const switchedRes = await app.senly.handler(
				new Request(
					`https://merchant.example/api/billing/checkout/sessions/public/${session.public_token}/currency`,
					{
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ currency: "USD" }),
					},
				),
			);
			const rawSwitched = z.looseObject({}).parse(await switchedRes.json());
			for (const forbidden of [
				"customer_id",
				"customer_email",
				"payment_intent_id",
				"test_clock_id",
				"metadata",
				"payer",
			]) {
				expect(forbidden in rawSwitched).toBe(false);
			}
			const switched = {
				status: switchedRes.status,
				headers: switchedRes.headers,
				json: CheckoutSessionPublicResponseSchema.parse(rawSwitched),
			};
			expect(switched.status, JSON.stringify(switched.json)).toBe(200);
			expect(switched.json.currency).toBe("USD");

			const updatedAttempt =
				await app.context.internalAdapter.findPaymentAttempt(
					transferAttempt.id,
				);
			expect(updatedAttempt?.status).toBe("SUPERSEDED");
			expect(updatedAttempt?.watch_until).not.toBeNull();

			const keysAfter =
				await app.context.internalAdapter.listPaymentAttemptMatchKeysForAttempt(
					transferAttempt.id,
				);
			expect(keysAfter).toHaveLength(1);
			expect(keysAfter[0]).toMatchObject({
				id: heldKey.id,
				match_key: matchKey,
				reserved: true,
			});
		});

		it("Proposals 7 & 8: payment link session supports currency switch, invoice pay link /pay/:token/currency returns 404, and USD subscription session respects days_until_due (or defaults to 7)", async () => {
			const paymentFixture = await makeFixture({
				mode: "PAYMENT",
				kesAmount: 100_000,
				usdAmount: 775,
			});
			const link = await created<{ id: string; token: string }>(
				"/payment_links",
				{
					mode: "PAYMENT",
					currency: Currency.KES,
					line_items: [{ price_id: paymentFixture.price.id, quantity: 1 }],
					checkout: { base_url: "https://shop.example.co.ke" },
					success_url: "/thanks",
					cancel_url: "/cancel",
				},
			);
			const visit = await app.request<{ public_token: string }>(
				"POST",
				`/payment_links/public/${link.token}/sessions`,
				{ email: `visitor${seq}@example.co.ke`, name: "Wanjiru" },
			);
			expect(visit.status, JSON.stringify(visit.json)).toBe(201);
			const linkSwitch = await app.request<PublicSession>(
				"POST",
				`/checkout/sessions/public/${visit.json.public_token}/currency`,
				{ currency: "USD" },
			);
			expect(linkSwitch.status, JSON.stringify(linkSwitch.json)).toBe(200);
			expect(linkSwitch.json.currency).toBe("USD");
			expect(linkSwitch.json.amount_total).toBe(775);

			const payLinkCurrency = await app.request(
				"POST",
				"/pay/pay_tok_doesnotexist/currency",
				{ currency: "USD" },
			);
			expect(payLinkCurrency.status).toBe(404);

			const subFixtureCustom = await makeFixture({
				mode: "SUBSCRIPTION",
				kesAmount: 150_000,
				usdAmount: 775,
			});
			const subSessionCustom = await created<Session>("/checkout/sessions", {
				mode: "SUBSCRIPTION",
				customer_id: subFixtureCustom.customer.id,
				line_items: [{ price_id: subFixtureCustom.price.id, quantity: 1 }],
				days_until_due: 14,
				success_url: "/thanks",
				cancel_url: "/cancel",
				checkout: { base_url: "https://shop.example.co.ke" },
			});
			const switchedSub = await app.request<PublicSession>(
				"POST",
				`/checkout/sessions/public/${subSessionCustom.public_token}/currency`,
				{ currency: "USD" },
			);
			expect(switchedSub.status).toBe(200);
			const paidSubCustom = await app.request<{
				status: string;
				checkout_session_status: string;
			}>(
				"POST",
				`/checkout/sessions/public/${subSessionCustom.public_token}/pay`,
				{},
			);
			expect(paidSubCustom.status, JSON.stringify(paidSubCustom.json)).toBe(
				200,
			);
			expect(paidSubCustom.json.checkout_session_status).toBe("COMPLETE");
			const completedCustom = await app.request<Session>(
				"GET",
				`/checkout/sessions/${subSessionCustom.id}`,
			);
			const subCustom = await app.request<{
				collection_method: string;
				currency: string;
				days_until_due: number | null;
			}>("GET", `/subscriptions/${completedCustom.json.subscription_id}`);
			expect(subCustom.json.collection_method).toBe(
				CollectionMethod.SEND_INVOICE,
			);
			expect(subCustom.json.currency).toBe("USD");
			expect(subCustom.json.days_until_due).toBe(14);

			const subFixtureDefault = await makeFixture({
				mode: "SUBSCRIPTION",
				kesAmount: 150_000,
				usdAmount: 775,
			});
			const subSessionDefault = await created<Session>("/checkout/sessions", {
				mode: "SUBSCRIPTION",
				customer_id: subFixtureDefault.customer.id,
				line_items: [{ price_id: subFixtureDefault.price.id, quantity: 1 }],
				success_url: "/thanks",
				cancel_url: "/cancel",
				checkout: { base_url: "https://shop.example.co.ke" },
			});
			await app.request(
				"POST",
				`/checkout/sessions/public/${subSessionDefault.public_token}/currency`,
				{ currency: "USD" },
			);
			const paidSubDefault = await app.request(
				"POST",
				`/checkout/sessions/public/${subSessionDefault.public_token}/pay`,
				{},
			);
			expect(paidSubDefault.status).toBe(200);
			const completedDefault = await app.request<Session>(
				"GET",
				`/checkout/sessions/${subSessionDefault.id}`,
			);
			const subDefault = await app.request<{
				collection_method: string;
				currency: string;
				days_until_due: number | null;
			}>("GET", `/subscriptions/${completedDefault.json.subscription_id}`);
			expect(subDefault.json.collection_method).toBe(
				CollectionMethod.SEND_INVOICE,
			);
			expect(subDefault.json.currency).toBe("USD");
			expect(subDefault.json.days_until_due).toBe(7);
		});

		it("#1641 AC 1-4: caps currency switches at 4 (5th refused with CURRENCY_SWITCH_LIMIT_EXCEEDED), replaces discount_redemptions atomically keeping limited coupon counts stable, and documents the switch limit", async () => {
			const fixture = await makeFixture({
				kesAmount: 100_000,
				usdAmount: 775,
			});
			const limitedDiscount = await created<{ id: string; code: string }>(
				"/discounts",
				{
					code: `LIMITED_${seq}`,
					name: "Limited 10%",
					type: "PERCENTAGE",
					percent_off: 10,
					max_uses: 1,
					max_uses_per_customer: 1,
				},
			);
			const createdCodes = await app.request<{
				data: Array<{ id: string; code: string }>;
			}>("POST", `/discounts/${limitedDiscount.id}/codes`, {
				count: 1,
				max_uses: 1,
				customer_id: fixture.customer.id,
			});
			expect(createdCodes.status, JSON.stringify(createdCodes.json)).toBe(201);
			const singleCode = createdCodes.json.data[0]!;

			const session = await created<Session>("/checkout/sessions", {
				mode: "PAYMENT",
				customer_id: fixture.customer.id,
				line_items: [{ price_id: fixture.price.id, quantity: 1 }],
				allow_promotion_codes: true,
				success_url: "/thanks",
				cancel_url: "/cancel",
				checkout: { base_url: "https://shop.example.co.ke" },
			});
			const appliedCode = await app.request<PublicSession>(
				"POST",
				`/checkout/sessions/public/${session.public_token}/discount`,
				{ code: singleCode.code },
			);
			expect(appliedCode.status, JSON.stringify(appliedCode.json)).toBe(200);

			const initialRedemptionId = randomUUID();
			await app.database.pool.query(
				`insert into discount_redemptions
				  (id, discount_id, customer_id, invoice_id, subscription_id, discount_code_id, discount_amount, currency)
				 values ($1, $2, $3, null, null, $4, $5, 'KES')`,
				[
					initialRedemptionId,
					stripPrefix(limitedDiscount.id),
					stripPrefix(fixture.customer.id),
					stripPrefix(singleCode.id),
					10_000,
				],
			);
			const currentMeta =
				await app.context.internalAdapter.findCheckoutSessionInternalMetadata(
					stripPrefix(session.id),
				);
			await app.database.pool.query(
				`update checkout_sessions set internal_metadata = $2 where id = $1`,
				[
					stripPrefix(session.id),
					JSON.stringify(
						withTrackedDiscountRedemptionIds(currentMeta, [
							initialRedemptionId,
						]),
					),
				],
			);

			const unrelatedDiscount = await created<{ id: string }>("/discounts", {
				code: `UNRELATED_${seq}`,
				name: "Unrelated 5%",
				type: "PERCENTAGE",
				percent_off: 5,
			});
			const unrelatedRedemptionId = randomUUID();
			await app.database.pool.query(
				`insert into discount_redemptions
				  (id, discount_id, customer_id, invoice_id, subscription_id, discount_code_id, discount_amount, currency)
				 values ($1, $2, $3, null, null, null, $4, 'KES')`,
				[
					unrelatedRedemptionId,
					stripPrefix(unrelatedDiscount.id),
					stripPrefix(fixture.customer.id),
					5_000,
				],
			);

			const countRedemptions = async () => {
				const { rows } = await app.database.pool.query<{
					id: string;
					currency: string;
					discount_amount: number;
					discount_code_id: string | null;
					customer_id: string;
				}>(
					`select id, currency, discount_amount, discount_code_id, customer_id
					   from discount_redemptions
					  where discount_id = $1`,
					[stripPrefix(limitedDiscount.id)],
				);
				return rows;
			};

			const s1 = await app.request<PublicSession>(
				"POST",
				`/checkout/sessions/public/${session.public_token}/currency`,
				{ currency: "USD" },
			);
			expect(s1.status).toBe(200);
			expect(s1.json.currency).toBe("USD");
			const rowsAfter1 = await countRedemptions();
			expect(rowsAfter1).toHaveLength(1);
			expect(rowsAfter1[0]!.id).not.toBe(initialRedemptionId);
			expect(rowsAfter1[0]!.currency).toBe("USD");
			expect(Number(rowsAfter1[0]!.discount_amount)).toBe(77);
			expect(rowsAfter1[0]!.discount_code_id).toBe(stripPrefix(singleCode.id));
			expect(rowsAfter1[0]!.customer_id).toBe(stripPrefix(fixture.customer.id));

			const noop = await app.request<PublicSession>(
				"POST",
				`/checkout/sessions/public/${session.public_token}/currency`,
				{ currency: "USD" },
			);
			expect(noop.status).toBe(200);

			const s2 = await app.request<PublicSession>(
				"POST",
				`/checkout/sessions/public/${session.public_token}/currency`,
				{ currency: "KES" },
			);
			expect(s2.status).toBe(200);
			const rowsAfter2 = await countRedemptions();
			expect(rowsAfter2).toHaveLength(1);
			expect(rowsAfter2[0]!.currency).toBe("KES");
			expect(Number(rowsAfter2[0]!.discount_amount)).toBe(10_000);
			expect(rowsAfter2[0]!.discount_code_id).toBe(stripPrefix(singleCode.id));

			const s3 = await app.request<PublicSession>(
				"POST",
				`/checkout/sessions/public/${session.public_token}/currency`,
				{ currency: "USD" },
			);
			expect(s3.status).toBe(200);
			expect(await countRedemptions()).toHaveLength(1);

			const s4 = await app.request<PublicSession>(
				"POST",
				`/checkout/sessions/public/${session.public_token}/currency`,
				{ currency: "KES" },
			);
			expect(s4.status).toBe(200);
			const rowsAfter4 = await countRedemptions();
			expect(rowsAfter4).toHaveLength(1);
			expect(rowsAfter4[0]!.currency).toBe("KES");

			const s5 = await app.request<ErrorBody>(
				"POST",
				`/checkout/sessions/public/${session.public_token}/currency`,
				{ currency: "USD" },
			);
			expect(s5.status).toBe(409);
			expect(s5.json.error.code).toBe("CURRENCY_SWITCH_LIMIT_EXCEEDED");
			expect(await countRedemptions()).toHaveLength(1);

			const { rows: unrelatedAfter } = await app.database.pool.query<{
				id: string;
				currency: string;
				discount_amount: number;
			}>(
				`select id, currency, discount_amount from discount_redemptions where id = $1`,
				[unrelatedRedemptionId],
			);
			expect(unrelatedAfter).toHaveLength(1);
			expect(unrelatedAfter[0]!.currency).toBe("KES");
			expect(Number(unrelatedAfter[0]!.discount_amount)).toBe(5_000);

			const result = await app.request(
				"POST",
				`/checkout/sessions/public/${session.public_token}/pay`,
				{ phone_number: "254708000001" },
			);
			expect(result.status, JSON.stringify(result.json)).toBe(202);
			const completedSession = await app.waitFor(
				() => app.request<Session>("GET", `/checkout/sessions/${session.id}`),
				(res) => res.json.status === CheckoutSessionStatus.COMPLETE,
			);
			expect(completedSession.json.status).toBe(CheckoutSessionStatus.COMPLETE);
			const charged = await app.context.internalAdapter.findPaymentIntentById(
				completedSession.json.payment_intent_id!,
			);
			expect(charged).toMatchObject({
				amount_received: 90_000,
				currency: "KES",
				status: PaymentIntentStatus.SUCCEEDED,
			});
			const rowsAfterComplete = await countRedemptions();
			expect(rowsAfterComplete).toHaveLength(1);
			expect(rowsAfterComplete[0]!.currency).toBe("KES");
			expect(rowsAfterComplete[0]!.discount_code_id).toBe(
				stripPrefix(singleCode.id),
			);
			const checkoutDoc = readFileSync(
				resolve(
					import.meta.dir,
					"../../../../../../apps/docs/content/docs/checkout.mdx",
				),
				"utf8",
			);
			expect(checkoutDoc).toContain("up to 4 switches");
			expect(checkoutDoc).toContain("CURRENCY_SWITCH_LIMIT_EXCEEDED");
		});

		it("abandons an INCOMPLETE KES subscription on switch to USD so subsequent POST /pay creates a real USD SEND_INVOICE subscription with no orphaned intents", async () => {
			const fixture = await makeFixture({
				mode: "SUBSCRIPTION",
				kesAmount: 150_000,
				usdAmount: 775,
			});
			const session = await created<Session>("/checkout/sessions", {
				mode: "SUBSCRIPTION",
				customer_id: fixture.customer.id,
				line_items: [{ price_id: fixture.price.id, quantity: 1 }],
				days_until_due: 10,
				success_url: "/thanks",
				cancel_url: "/cancel",
				checkout: { base_url: "https://shop.example.co.ke" },
			});

			const kesPay = await app.request(
				"POST",
				`/checkout/sessions/public/${session.public_token}/pay`,
				{ phone_number: "254708000004" },
			);
			expect(kesPay.status, JSON.stringify(kesPay.json)).toBe(202);

			const afterKesPay = await app.request<Session>(
				"GET",
				`/checkout/sessions/${session.id}`,
			);
			const oldKesSubId = afterKesPay.json.subscription_id!;
			const oldKesIntentId = afterKesPay.json.payment_intent_id!;
			expect(oldKesSubId).toBeTruthy();
			expect(oldKesIntentId).toBeTruthy();

			await app.waitFor(
				() => app.context.internalAdapter.findPaymentIntentById(oldKesIntentId),
				(intent) => intent?.latest_attempt?.status === "FAILED",
			);

			const switched = await app.request<PublicSession>(
				"POST",
				`/checkout/sessions/public/${session.public_token}/currency`,
				{ currency: "USD" },
			);
			expect(switched.status, JSON.stringify(switched.json)).toBe(200);
			expect(switched.json.currency).toBe("USD");

			const oldSubAfter =
				await app.context.internalAdapter.findSubscriptionById(oldKesSubId);
			expect(oldSubAfter?.status).toBe(SubscriptionStatus.INCOMPLETE_EXPIRED);
			const oldSubInvoices = await app.database.pool.query<{ status: string }>(
				`select status from invoices where subscription_id = $1`,
				[stripPrefix(oldKesSubId)],
			);
			expect(
				oldSubInvoices.rows.every((row) => row.status === InvoiceStatus.VOID),
			).toBe(true);

			const sessionAfterSwitch = await app.request<Session>(
				"GET",
				`/checkout/sessions/${session.id}`,
			);
			expect(sessionAfterSwitch.json.subscription_id).toBeNull();
			const usdSwitchIntentId = sessionAfterSwitch.json.payment_intent_id!;
			expect(usdSwitchIntentId).toBeTruthy();

			const usdPay = await app.request<{
				status: string;
				checkout_session_status: string;
			}>("POST", `/checkout/sessions/public/${session.public_token}/pay`, {});
			expect(usdPay.status, JSON.stringify(usdPay.json)).toBe(200);
			expect(usdPay.json.checkout_session_status).toBe("COMPLETE");

			const completed = await app.request<Session>(
				"GET",
				`/checkout/sessions/${session.id}`,
			);
			expect(completed.json.subscription_id).toBeTruthy();
			expect(completed.json.subscription_id).not.toBe(oldKesSubId);
			const newUsdSub = await app.request<{
				collection_method: string;
				currency: string;
				days_until_due: number | null;
			}>("GET", `/subscriptions/${completed.json.subscription_id}`);
			expect(newUsdSub.json.collection_method).toBe(
				CollectionMethod.SEND_INVOICE,
			);
			expect(newUsdSub.json.currency).toBe("USD");
			expect(newUsdSub.json.days_until_due).toBe(10);

			const dangling = await app.database.pool.query<{
				id: string;
				status: string;
			}>(
				`select id, status from payment_intents
				  where metadata->>'checkout_session_id' = $1
				    and status = 'REQUIRES_CONFIRMATION'`,
				[session.id],
			);
			expect(dangling.rows).toHaveLength(0);
		});

		it("updates switch-created intent on post-switch POST /discount, reuses it on POST /pay without orphans, refuses agent-order switch, and rejects days_until_due on PAYMENT sessions", async () => {
			const fixture = await makeFixture({
				kesAmount: 100_000,
				usdAmount: 775,
			});

			const badDays = await app.request<ErrorBody>(
				"POST",
				"/checkout/sessions",
				{
					mode: "PAYMENT",
					customer_id: fixture.customer.id,
					line_items: [{ price_id: fixture.price.id, quantity: 1 }],
					days_until_due: 7,
					success_url: "/thanks",
					cancel_url: "/cancel",
				},
			);
			expect(badDays.status).toBe(400);
			expect(badDays.json.error.code).toBe("VALIDATION_ERROR");

			const save10 = await created<{ id: string; code: string }>("/discounts", {
				code: `POSTSW_${seq}`,
				name: "Post-switch 10%",
				type: "PERCENTAGE",
				percent_off: 10,
			});
			const session = await created<Session>("/checkout/sessions", {
				mode: "PAYMENT",
				currency: Currency.USD,
				customer_id: fixture.customer.id,
				line_items: [{ price_id: fixture.price.id, quantity: 1 }],
				allow_promotion_codes: true,
				success_url: "/thanks",
				cancel_url: "/cancel",
				checkout: { base_url: "https://shop.example.co.ke" },
			});
			const switchedToKes = await app.request<PublicSession>(
				"POST",
				`/checkout/sessions/public/${session.public_token}/currency`,
				{ currency: "KES" },
			);
			expect(switchedToKes.status).toBe(200);
			const afterSwitch = await app.request<Session>(
				"GET",
				`/checkout/sessions/${session.id}`,
			);
			const switchIntentId = afterSwitch.json.payment_intent_id!;
			expect(switchIntentId).toBeTruthy();

			const applied = await app.request<PublicSession>(
				"POST",
				`/checkout/sessions/public/${session.public_token}/discount`,
				{ code: save10.code },
			);
			expect(applied.status, JSON.stringify(applied.json)).toBe(200);
			expect(applied.json.amount_total).toBe(90_000);

			const updatedIntent =
				await app.context.internalAdapter.findPaymentIntentById(switchIntentId);
			expect(updatedIntent?.amount).toBe(90_000);
			expect(updatedIntent?.status).toBe(
				PaymentIntentStatus.REQUIRES_CONFIRMATION,
			);

			const payRes = await app.request(
				"POST",
				`/checkout/sessions/public/${session.public_token}/pay`,
				{ phone_number: "254708374149" },
			);
			expect(payRes.status, JSON.stringify(payRes.json)).toBe(202);
			const afterPay = await app.request<Session>(
				"GET",
				`/checkout/sessions/${session.id}`,
			);
			expect(afterPay.json.payment_intent_id).toBe(switchIntentId);
			const dangling = await app.database.pool.query<{ id: string }>(
				`select id from payment_intents
				  where metadata->>'checkout_session_id' = $1
				    and status = 'REQUIRES_CONFIRMATION'`,
				[session.id],
			);
			expect(dangling.rows).toHaveLength(0);

			const agentSession = await created<Session>("/checkout/sessions", {
				mode: "PAYMENT",
				customer_id: fixture.customer.id,
				line_items: [{ price_id: fixture.price.id, quantity: 1 }],
				success_url: "/thanks",
				cancel_url: "/cancel",
				checkout: { base_url: "https://shop.example.co.ke" },
			});
			await app.database.pool.query(
				`update checkout_sessions set agent_order_id = $2 where id = $1`,
				[stripPrefix(agentSession.id), randomUUID()],
			);
			const agentSwitch = await app.request<ErrorBody>(
				"POST",
				`/checkout/sessions/public/${agentSession.public_token}/currency`,
				{ currency: "USD" },
			);
			expect(agentSwitch.status).toBe(409);
			expect(agentSwitch.json.error.code).toBe("CHECKOUT_SESSION_NOT_PAYABLE");
			expect(agentSwitch.json.error.context?.reason).toBe("agent_order");
		});
	},
);

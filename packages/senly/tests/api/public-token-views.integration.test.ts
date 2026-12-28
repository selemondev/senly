import { createCheckoutClient } from "@senly/billing-core";
import { CollectionMethod, Currency, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buyerPaymentOptionsResponseSchema } from "@/core/schemas";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const RAW_PHONE = "254708000001";
const PHONE_TAIL = "708000001";
const CUSTOMER_EMAIL = "buyer.privacy.audit@example.co.ke";

type CreatedId = { id: string };
type CreatedSession = { id: string; public_token: string };
type CreatedInvoice = { id: string; payment_token?: string; pay_url?: string };
type CreatedPaymentLink = { id: string; token: string };
type CreatedPortalSession = { token: string };
type PublicRequestBody =
	| { code: string }
	| { phone_number: string }
	| { email: string }
	| {
			selection: {
				type: "mobile_money";
				network: string;
				quote: string;
				channel: "prompt";
				phone: string;
			};
	  }
	| Record<never, never>;

describe.skipIf(skip !== null)(
	"Public buyer token routes omit payer.value and send Cache-Control: no-store",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const assertBuyerSafeResponse = async (
			label: string,
			method: "GET" | "POST",
			path: string,
			expectedStatus: number,
			body?: PublicRequestBody,
		) => {
			const requestInit: RequestInit = { method };
			if (body !== undefined) {
				requestInit.headers = {
					"Content-Type": "application/json",
					"Idempotency-Key": crypto.randomUUID(),
				};
				requestInit.body = JSON.stringify(body);
			}
			const response = await app.senly.handler(
				new Request(`${app.context.baseURL}${path}`, requestInit),
			);
			const rawText = await response.text();
			expect(response.status, `${label}: ${rawText}`).toBe(expectedStatus);
			expect(
				response.headers.get("cache-control"),
				`${label} Cache-Control`,
			).toContain("no-store");
			expect(rawText, `${label} must not contain "payer"`).not.toContain(
				'"payer"',
			);
			expect(
				rawText,
				`${label} must not contain raw payer phone`,
			).not.toContain(PHONE_TAIL);
			return rawText;
		};

		it("omits payer and raw payer.value across every public token view", async () => {
			const suffix = crypto.randomUUID().slice(0, 8);
			const customerRes = await app.request<CreatedId>("POST", "/customers", {
				email: CUSTOMER_EMAIL,
				first_name: "Amina",
				last_name: "Wanjiru",
				phone_number: `+${RAW_PHONE}`,
			});
			expect(customerRes.status, JSON.stringify(customerRes.json)).toBe(201);
			const customerId = customerRes.json.id;

			const productRes = await app.request<CreatedId>("POST", "/products", {
				name: `Privacy Audit ${suffix}`,
				type: Product.SERVICE,
			});
			expect(productRes.status, JSON.stringify(productRes.json)).toBe(201);

			const priceRes = await app.request<CreatedId>("POST", "/prices", {
				product_id: productRes.json.id,
				unit_amount: 50_000,
				currency: Currency.KES,
				type: "ONE_TIME",
			});
			expect(priceRes.status, JSON.stringify(priceRes.json)).toBe(201);

			const discountCode = `AUDIT10${suffix.toUpperCase()}`;
			const discountRes = await app.request<CreatedId>("POST", "/discounts", {
				code: discountCode,
				type: "PERCENTAGE",
				percent_off: 10,
				duration: "ONCE",
				applies_to_all_products: true,
				applies_to_all_prices: true,
			});
			expect(discountRes.status, JSON.stringify(discountRes.json)).toBe(201);

			const sessionRes = await app.request<CreatedSession>(
				"POST",
				"/checkout/sessions",
				{
					mode: "PAYMENT",
					customer_id: customerId,
					allow_promotion_codes: true,
					line_items: [{ price_id: priceRes.json.id, quantity: 1 }],
					checkout: { base_url: "https://shop.example.co.ke" },
					success_url: "/success",
					cancel_url: "/cancel",
				},
			);
			expect(sessionRes.status, JSON.stringify(sessionRes.json)).toBe(201);
			const sessionToken = sessionRes.json.public_token;

			await assertBuyerSafeResponse(
				"GET /checkout/sessions/public/:token",
				"GET",
				`/checkout/sessions/public/${sessionToken}`,
				200,
			);
			await assertBuyerSafeResponse(
				"POST /checkout/sessions/public/:token/discount",
				"POST",
				`/checkout/sessions/public/${sessionToken}/discount`,
				200,
				{ code: discountCode },
			);
			const optionsBody = await assertBuyerSafeResponse(
				"GET /checkout/sessions/public/:token/payment_options",
				"GET",
				`/checkout/sessions/public/${sessionToken}/payment_options`,
				200,
			);
			const { options } = buyerPaymentOptionsResponseSchema.parse(
				JSON.parse(optionsBody),
			);
			const mobile = options.find((option) => option.type === "mobile_money");
			const network = mobile?.networks.find((option) => option.id === "mpesa");
			if (!network?.quote)
				throw new Error("Expected an M-PESA quote after applying the discount");
			await assertBuyerSafeResponse(
				"POST /checkout/sessions/public/:token/pay",
				"POST",
				`/checkout/sessions/public/${sessionToken}/pay`,
				202,
				{
					selection: {
						type: "mobile_money",
						network: network.id,
						quote: network.quote,
						channel: "prompt",
						phone: `+${RAW_PHONE}`,
					},
				},
			);
			await assertBuyerSafeResponse(
				"GET /checkout/sessions/public/:token/attempt",
				"GET",
				`/checkout/sessions/public/${sessionToken}/attempt`,
				200,
			);

			const invoiceRes = await app.request<CreatedInvoice>(
				"POST",
				"/invoices",
				{
					customer_id: customerId,
					currency: Currency.KES,
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
				},
			);
			expect(invoiceRes.status, JSON.stringify(invoiceRes.json)).toBe(201);
			const lineItemRes = await app.request("POST", "/invoice_line_items", {
				invoice_id: invoiceRes.json.id,
				description: "Audit Item",
				unit_amount: 50_000,
				currency: Currency.KES,
			});
			expect(lineItemRes.status, JSON.stringify(lineItemRes.json)).toBe(201);
			const finalizedRes = await app.request<CreatedInvoice>(
				"POST",
				`/invoices/${invoiceRes.json.id}/finalize`,
				{},
			);
			expect(finalizedRes.status, JSON.stringify(finalizedRes.json)).toBe(200);
			const tokenQuery = await app.database.pool.query<{
				payment_token: string;
			}>("select payment_token from invoices where id = $1", [
				invoiceRes.json.id.replace(/^in_/, ""),
			]);
			const payToken = tokenQuery.rows[0]?.payment_token;
			expect(payToken).toBeTruthy();

			await assertBuyerSafeResponse(
				"GET /pay/:token",
				"GET",
				`/pay/${payToken}`,
				200,
			);
			await assertBuyerSafeResponse(
				"GET /pay/:token/payment_options",
				"GET",
				`/pay/${payToken}/payment_options`,
				200,
			);
			await assertBuyerSafeResponse(
				"POST /pay/:token",
				"POST",
				`/pay/${payToken}`,
				202,
				{ phone_number: `+${RAW_PHONE}` },
			);
			await assertBuyerSafeResponse(
				"GET /pay/:token/attempt",
				"GET",
				`/pay/${payToken}/attempt`,
				200,
			);

			const linkRes = await app.request<CreatedPaymentLink>(
				"POST",
				"/payment_links",
				{
					mode: "PAYMENT",
					line_items: [{ price_id: priceRes.json.id, quantity: 1 }],
					checkout: { base_url: "https://shop.example.co.ke" },
					success_url: "/success",
					cancel_url: "/cancel",
				},
			);
			expect(linkRes.status, JSON.stringify(linkRes.json)).toBe(201);
			const linkToken = linkRes.json.token;

			await assertBuyerSafeResponse(
				"GET /payment_links/public/:token",
				"GET",
				`/payment_links/public/${linkToken}`,
				200,
			);
			await assertBuyerSafeResponse(
				"POST /payment_links/public/:token/sessions",
				"POST",
				`/payment_links/public/${linkToken}/sessions`,
				201,
				{ email: CUSTOMER_EMAIL },
			);

			const portalRes = await app.request<CreatedPortalSession>(
				"POST",
				"/customer_portal/sessions",
				{ customer_id: customerId, expires_in: 3600 },
			);
			expect(portalRes.status, JSON.stringify(portalRes.json)).toBe(201);
			const portalToken = portalRes.json.token;

			for (const suffixPath of [
				"",
				"/invoices",
				"/payment_methods",
				"/subscriptions",
				"/usage",
			]) {
				await assertBuyerSafeResponse(
					`GET /customer_portal/:token${suffixPath}`,
					"GET",
					`/customer_portal/${portalToken}${suffixPath}`,
					200,
				);
			}

			const benefitsRes = await app.request<CreatedPortalSession>(
				"POST",
				"/benefits/portal/sessions",
				{ customer_id: customerId, expires_in: 3600 },
			);
			expect(benefitsRes.status, JSON.stringify(benefitsRes.json)).toBe(201);
			await assertBuyerSafeResponse(
				"GET /benefits/portal/:token",
				"GET",
				`/benefits/portal/${benefitsRes.json.token}`,
				200,
			);
		}, 120_000);

		it("switches checkout currency end-to-end through createCheckoutClient and POST /checkout/sessions/public/:token/currency", async () => {
			const suffix = crypto.randomUUID().slice(0, 8);
			const switchPhone = "254708000002";
			const switchPhoneTail = "708000002";
			const customerRes = await app.request<CreatedId>("POST", "/customers", {
				email: `switch.${suffix}@example.co.ke`,
				first_name: "Amina",
				last_name: "Wanjiru",
				phone_number: `+${switchPhone}`,
			});
			expect(customerRes.status, JSON.stringify(customerRes.json)).toBe(201);

			const productRes = await app.request<CreatedId>("POST", "/products", {
				name: `Multi Currency ${suffix}`,
				type: Product.SERVICE,
			});
			expect(productRes.status, JSON.stringify(productRes.json)).toBe(201);

			const priceRes = await app.request<CreatedId>("POST", "/prices", {
				product_id: productRes.json.id,
				unit_amount: 50_000,
				currency: Currency.KES,
				type: "ONE_TIME",
				currency_options: { USD: { unit_amount: 400 } },
			});
			expect(priceRes.status, JSON.stringify(priceRes.json)).toBe(201);

			const sessionRes = await app.request<CreatedSession>(
				"POST",
				"/checkout/sessions",
				{
					mode: "PAYMENT",
					customer_id: customerRes.json.id,
					line_items: [{ price_id: priceRes.json.id, quantity: 1 }],
					checkout: { base_url: "https://shop.example.co.ke" },
					success_url: "/success",
					cancel_url: "/cancel",
				},
			);
			expect(sessionRes.status, JSON.stringify(sessionRes.json)).toBe(201);
			const token = sessionRes.json.public_token;

			const seenHeaders: Array<{ url: string; cacheControl: string | null }> =
				[];
			const client = createCheckoutClient({
				apiURL: app.context.baseURL,
				token,
				fetch: async (input, init) => {
					expect(init?.credentials).toBe("omit");
					const response = await app.senly.handler(new Request(input, init));
					const cloned = response.clone();
					const bodyText = await cloned.text();
					expect(bodyText).not.toContain('"payer"');
					expect(bodyText).not.toContain(switchPhoneTail);
					seenHeaders.push({
						url: input,
						cacheControl: response.headers.get("cache-control"),
					});
					return response;
				},
			});

			const loaded = Promise.withResolvers<void>();
			const unsubscribe = client.subscribe(() => {
				if (client.getSnapshot().options.status === "loading") return;
				unsubscribe();
				loaded.resolve();
			});
			await loaded.promise;
			expect(client.getSnapshot().currency).toBe("KES");
			expect(client.getSnapshot().totals?.total).toBe(50_000);

			await client.switchCurrency("USD");
			expect(client.getSnapshot().currency).toBe("USD");
			expect(client.getSnapshot().totals).toMatchObject({
				currency: "USD",
				subtotal: 400,
				discount: 0,
				tax: 0,
				total: 400,
			});

			const afterSwitchOptions = await client.transport.paymentOptions(
				new AbortController().signal,
			);
			expect(afterSwitchOptions.currency).toBe("USD");
			expect(afterSwitchOptions.totals?.total).toBe(400);
			expect(afterSwitchOptions.options).toEqual([]);
			await client.switchCurrency("KES");
			const restored = await client.transport.paymentOptions(
				new AbortController().signal,
			);
			expect(restored.options).toEqual([
				{
					type: "mobile_money",
					currency: "KES",
					networks: [{ id: "mpesa", name: "M-PESA" }],
				},
			]);

			expect(
				seenHeaders.every((entry) => entry.cacheControl?.includes("no-store")),
			).toBe(true);
			client.destroy();
		}, 120_000);
	},
);

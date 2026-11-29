import { CollectionMethod, Currency, Price, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { priceCreateSchema } from "@/core/schemas";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

type ErrorBody = {
	error: {
		code: string;
		param?: string;
		message: string;
		context?: { amount?: number; step?: number };
	};
};

const KES_1500_50 = 150_050;

describe.skipIf(testClockUnavailable() !== null)(
	"amounts M-PESA cannot charge are refused when they are set (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;
		let productId: string;
		let customerId: string;

		beforeAll(async () => {
			app = await createTestClockApp();
			const product = await app.request<{ id: string }>("POST", "/products", {
				name: "Field notebook",
				type: Product.SERVICE,
			});
			productId = product.json.id;
			const customer = await app.request<{ id: string }>("POST", "/customers", {
				email: "achieng@example.com",
				first_name: "Achieng",
				phone_number: "+254712000555",
			});
			customerId = customer.json.id;
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const expectRefused = (
			result: { status: number; json: ErrorBody },
			param: string,
			amount: number,
		) => {
			expect(result.status, JSON.stringify(result.json)).toBe(400);
			expect(result.json.error).toMatchObject({
				code: "INVALID_AMOUNT",
				param,
				context: { amount, step: 100 },
			});
		};

		const createPrice = (body: {
			currency: Currency;
			unit_amount: number;
			currency_options?: Partial<Record<Currency, { unit_amount: number }>>;
		}) =>
			app.request<{ id: string } & ErrorBody>("POST", "/prices", {
				product_id: productId,
				type: Price.ONE_TIME,
				...body,
			});

		const storedPrice = (currency: Currency, unitAmount: number) =>
			app.context.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: productId,
					unit_amount: unitAmount,
					currency,
					type: Price.ONE_TIME,
				}),
			);

		const sessionCount = async () => {
			const { rows } = await app.database.pool.query<{ count: string }>(
				"select count(*) as count from checkout_sessions",
			);
			return Number(rows[0]?.count);
		};

		test("a KES 1,500.50 price is refused and KES 1,500 is created", async () => {
			const refused = await createPrice({
				currency: Currency.KES,
				unit_amount: KES_1500_50,
			});
			expectRefused(refused, "unit_amount", KES_1500_50);
			expect(refused.json.error.message).toContain("KES 1,500.50");

			const whole = await createPrice({
				currency: Currency.KES,
				unit_amount: 150_000,
			});
			expect(whole.status, JSON.stringify(whole.json)).toBe(201);
		});

		test("a USD 1,500.50 price is created because M-PESA does not charge USD", async () => {
			const usd = await createPrice({
				currency: Currency.USD,
				unit_amount: KES_1500_50,
			});
			expect(usd.status, JSON.stringify(usd.json)).toBe(201);
		});

		test("a KES currency option of KES 1,500.50 is refused on create and update", async () => {
			const refused = await createPrice({
				currency: Currency.USD,
				unit_amount: 1_000,
				currency_options: { KES: { unit_amount: KES_1500_50 } },
			});
			expectRefused(refused, "currency_options.KES.unit_amount", KES_1500_50);

			const usd = await createPrice({
				currency: Currency.USD,
				unit_amount: 1_000,
			});
			expect(usd.status, JSON.stringify(usd.json)).toBe(201);
			const update = await app.request<ErrorBody>(
				"PUT",
				`/prices/${usd.json.id}`,
				{ currency_options: { KES: { unit_amount: KES_1500_50 } } },
			);
			expectRefused(update, "currency_options.KES.unit_amount", KES_1500_50);
		});

		test("a PAYMENT checkout session for a stored KES 1,500.50 price is refused and none is created; USD is created", async () => {
			const kes = await storedPrice(Currency.KES, KES_1500_50);
			const before = await sessionCount();

			const refused = await app.request<ErrorBody>(
				"POST",
				"/checkout/sessions",
				{
					mode: "PAYMENT",
					customer_id: customerId,
					success_url: "/thanks",
					cancel_url: "/cancel",
					line_items: [{ price_id: kes.id, quantity: 1 }],
					checkout: { base_url: "https://shop.example.co.ke" },
				},
			);
			expectRefused(refused, "line_items", KES_1500_50);
			expect(await sessionCount()).toBe(before);

			const usd = await storedPrice(Currency.USD, KES_1500_50);
			const created = await app.request("POST", "/checkout/sessions", {
				mode: "PAYMENT",
				customer_id: customerId,
				success_url: "/thanks",
				cancel_url: "/cancel",
				line_items: [{ price_id: usd.id, quantity: 1 }],
				checkout: { base_url: "https://shop.example.co.ke" },
			});
			expect(created.status, JSON.stringify(created.json)).toBe(201);
		});

		const taxedKesPrice = async (
			currencyOptions?: Partial<Record<Currency, { unit_amount: number }>>,
		) => {
			const product = await app.request<{ id: string }>("POST", "/products", {
				name: `Kiondo basket ${crypto.randomUUID().slice(0, 8)}`,
				type: Product.SERVICE,
				tax: 16,
			});
			const price = await app.request<{ id: string } & ErrorBody>(
				"POST",
				"/prices",
				{
					product_id: product.json.id,
					type: Price.ONE_TIME,
					currency: Currency.KES,
					unit_amount: 99_900,
					currency_options: currencyOptions,
				},
			);
			expect(price.status, JSON.stringify(price.json)).toBe(201);
			return price.json.id;
		};

		const openSession = (priceId: string) =>
			app.request<{ id: string; public_token: string } & ErrorBody>(
				"POST",
				"/checkout/sessions",
				{
					mode: "PAYMENT",
					customer_id: customerId,
					success_url: "/thanks",
					cancel_url: "/cancel",
					line_items: [{ price_id: priceId, quantity: 1 }],
					checkout: { base_url: "https://shop.example.co.ke" },
				},
			);

		test("a KES 999 session at 16% VAT with a USD option is created; M-PESA is refused at pay and USD is payable", async () => {
			const priceId = await taxedKesPrice({ USD: { unit_amount: 1_000 } });

			const session = await openSession(priceId);
			expect(session.status, JSON.stringify(session.json)).toBe(201);

			const paid = await app.request<ErrorBody>(
				"POST",
				`/checkout/sessions/public/${session.json.public_token}/pay`,
				{ phone_number: "254712000555" },
			);
			expect(paid.status, JSON.stringify(paid.json)).toBe(400);
			expect(paid.json.error).toMatchObject({
				code: "INVALID_AMOUNT",
				context: { amount: 115_884 },
			});

			const switched = await app.request<{
				currency: string;
				amount_total: number;
			}>(
				"POST",
				`/checkout/sessions/public/${session.json.public_token}/currency`,
				{ currency: Currency.USD },
			);
			expect(switched.status, JSON.stringify(switched.json)).toBe(200);
			expect(switched.json).toMatchObject({
				currency: Currency.USD,
				amount_total: 1_160,
			});
		});

		test("the same KES 999 session at 16% VAT with no USD option is refused at creation", async () => {
			const priceId = await taxedKesPrice();
			const before = await sessionCount();

			const refused = await openSession(priceId);

			expectRefused(refused, "line_items", 115_884);
			expect(await sessionCount()).toBe(before);
		});

		const draftWithLine = async (currency: Currency) => {
			const draft = await app.request<{ id: string }>("POST", "/invoices", {
				currency,
				customer_id: customerId,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			expect([200, 201], JSON.stringify(draft.json)).toContain(draft.status);
			const line = await app.request("POST", "/invoice_line_items", {
				currency,
				invoice_id: draft.json.id,
				description: "Field notebook",
				quantity: 1,
				unit_amount: KES_1500_50,
			});
			expect(line.status, JSON.stringify(line.json)).toBe(201);
			return draft.json.id;
		};

		test("finalizing a SEND_INVOICE invoice of KES 1,500.50 is refused and it stays a draft; USD opens", async () => {
			const kes = await draftWithLine(Currency.KES);
			const refused = await app.request<ErrorBody>(
				"POST",
				`/invoices/${kes}/finalize`,
				{ auto_advance: false },
			);
			expectRefused(refused, "amount_due", KES_1500_50);
			expect(
				(await app.context.internalAdapter.findInvoiceById(kes))?.status,
			).toBe("DRAFT");

			const usd = await draftWithLine(Currency.USD);
			const opened = await app.request<{ status: string; amount_due: number }>(
				"POST",
				`/invoices/${usd}/finalize`,
				{ auto_advance: false },
			);
			expect(opened.status, JSON.stringify(opened.json)).toBe(200);
			expect(opened.json).toMatchObject({
				status: "OPEN",
				amount_due: KES_1500_50,
			});
		});
	},
);

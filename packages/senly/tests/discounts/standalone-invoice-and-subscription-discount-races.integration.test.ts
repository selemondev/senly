import {
	BillingInterval,
	CollectionMethod,
	Currency,
	Price,
	Product,
	ProrationBehavior,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

type Json = string | number | boolean | null | Json[] | JsonObject;
type JsonObject = { [key: string]: Json };

const unavailable = testClockUnavailable();

describe.skipIf(unavailable !== null)(
	"standalone invoice lineItemDiscount enforcement and subscription discount/cadence races (real PostgreSQL)",
	() => {
		let app: TestClockApp;
		let seq = 0;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const post = async <T>(path: string, body: JsonObject): Promise<T> => {
			const res = await app.request<T>("POST", path, body);
			expect([200, 201], JSON.stringify(res.json)).toContain(res.status);
			return res.json;
		};

		const newCustomer = async (startIso = "2030-07-01T00:00:00.000Z") => {
			seq += 1;
			const phone = `254717${String(100_000 + seq).slice(-6)}`;
			const clock = await app.clock(`step6-${seq}`, new Date(startIso));
			const customer = await app.customer(clock.id, phone);
			return { clock, customer, phone };
		};

		const createPrice = async (
			unitAmount: number,
			type: Price,
			interval?: BillingInterval,
		) => {
			seq += 1;
			const product = await post<{ id: string }>("/products", {
				name: `Prod ${seq}`,
				type: Product.SERVICE,
			});
			const price = await post<{ id: string }>(
				"/prices",
				interval !== undefined
					? {
							product_id: product.id,
							unit_amount: unitAmount,
							currency: Currency.KES,
							type,
							billing_interval: interval,
							billing_interval_count: 1,
						}
					: {
							product_id: product.id,
							unit_amount: unitAmount,
							currency: Currency.KES,
							type,
						},
			);
			return { product, price };
		};

		const createPercentDiscount = async (extra: JsonObject = {}) => {
			seq += 1;
			return post<{ id: string }>("/discounts", {
				code: `PROMO${seq}`,
				name: `Promo ${seq}`,
				type: "PERCENTAGE",
				percent_off: 50,
				...extra,
			});
		};

		it("enforces max_uses, minimum_amount, product restrictions, and cleanup on standalone invoice line items", async () => {
			const { customer: c1 } = await newCustomer();
			const { customer: c2 } = await newCustomer();
			const { product: allowedProduct, price: allowedPrice } =
				await createPrice(10_000, Price.ONE_TIME);
			const { price: otherPrice } = await createPrice(10_000, Price.ONE_TIME);

			const discount = await createPercentDiscount({
				max_uses: 1,
				max_uses_per_customer: 1,
				currency_options: {
					KES: { minimum_amount: 5_000 },
				},
				applies_to_all_products: false,
				product_ids: [allowedProduct.id],
			});

			const draftBelowMin = await post<{ id: string }>("/invoices", {
				customer_id: c1.id,
				currency: Currency.KES,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				auto_advance: false,
			});
			const belowMinRes = await app.request<{ error?: { code?: string } }>(
				"POST",
				"/invoice_line_items",
				{
					invoice_id: draftBelowMin.id,
					price_id: allowedPrice.id,
					description: "Too cheap",
					unit_amount: 4_000,
					quantity: 1,
					currency: Currency.KES,
					discount_id: discount.id,
				},
			);
			expect(belowMinRes.status).toBe(400);
			expect(belowMinRes.json.error?.code).toBe("DISCOUNT_NOT_APPLICABLE");

			const wrongProductRes = await app.request<{ error?: { code?: string } }>(
				"POST",
				"/invoice_line_items",
				{
					invoice_id: draftBelowMin.id,
					price_id: otherPrice.id,
					description: "Wrong product",
					unit_amount: 10_000,
					quantity: 1,
					currency: Currency.KES,
					discount_id: discount.id,
				},
			);
			expect(wrongProductRes.status).toBe(400);
			expect(wrongProductRes.json.error?.code).toBe(
				"DISCOUNT_NOT_APPLICABLE_TO_ITEMS",
			);

			const validLine = await post<{ id: string; discount_amount: number }>(
				"/invoice_line_items",
				{
					invoice_id: draftBelowMin.id,
					price_id: allowedPrice.id,
					description: "Eligible",
					unit_amount: 10_000,
					quantity: 1,
					currency: Currency.KES,
					discount_id: discount.id,
				},
			);
			expect(validLine.discount_amount).toBe(5_000);

			const draft2 = await post<{ id: string }>("/invoices", {
				customer_id: c2.id,
				currency: Currency.KES,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				auto_advance: false,
			});
			const secondUse = await app.request<{ error?: { code?: string } }>(
				"POST",
				"/invoice_line_items",
				{
					invoice_id: draft2.id,
					price_id: allowedPrice.id,
					description: "Second customer blocked",
					unit_amount: 10_000,
					quantity: 1,
					currency: Currency.KES,
					discount_id: discount.id,
				},
			);
			expect(secondUse.status).toBe(400);
			expect(secondUse.json.error?.code).toBe("DISCOUNT_MAX_USES_REACHED");

			const delRes = await app.request(
				"DELETE",
				`/invoice_line_items/${validLine.id}`,
			);
			expect(delRes.status).toBe(200);

			const afterDelete = await post<{ discount_amount: number }>(
				"/invoice_line_items",
				{
					invoice_id: draft2.id,
					price_id: allowedPrice.id,
					description: "Freed after delete",
					unit_amount: 10_000,
					quantity: 1,
					currency: Currency.KES,
					discount_id: discount.id,
				},
			);
			expect(afterDelete.discount_amount).toBe(5_000);
		});

		it("serializes 5 concurrent standalone invoice line items racing for a max_uses: 1 discount", async () => {
			const discount = await createPercentDiscount({ max_uses: 1 });
			const drafts: string[] = [];
			for (let i = 0; i < 5; i += 1) {
				const { customer } = await newCustomer();
				const draft = await post<{ id: string }>("/invoices", {
					customer_id: customer.id,
					currency: Currency.KES,
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
					auto_advance: false,
				});
				drafts.push(draft.id);
			}

			const results = await Promise.all(
				drafts.map((invoiceId) =>
					app.request<{ error?: { code?: string } }>(
						"POST",
						"/invoice_line_items",
						{
							invoice_id: invoiceId,
							description: "Concurrent promo",
							unit_amount: 10_000,
							quantity: 1,
							currency: Currency.KES,
							discount_id: discount.id,
						},
					),
				),
			);
			const succeeded = results.filter((res) => res.status === 201);
			const rejected = results.filter(
				(res) =>
					res.status === 400 &&
					res.json.error?.code === "DISCOUNT_MAX_USES_REACHED",
			);
			expect(succeeded).toHaveLength(1);
			expect(rejected).toHaveLength(4);
		});

		it("serializes 5 concurrent PUT /subscriptions/:id calls racing for a max_uses: 1 discount", async () => {
			const discount = await createPercentDiscount({ max_uses: 1 });
			const { price } = await createPrice(
				10_000,
				Price.RECURRING,
				BillingInterval.MONTH,
			);
			const subIds: string[] = [];
			for (let i = 0; i < 5; i += 1) {
				const { customer } = await newCustomer();
				const sub = await post<{ id: string }>("/subscriptions", {
					customer_id: customer.id,
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
					trial_period_days: 7,
					items: [{ price_id: price.id, quantity: 1 }],
				});
				subIds.push(sub.id);
			}

			const results = await Promise.all(
				subIds.map((subId) =>
					app.request<{ error?: { code?: string } }>(
						"PUT",
						`/subscriptions/${subId}`,
						{ discount_id: discount.id },
					),
				),
			);
			const succeeded = results.filter((res) => res.status === 200);
			const rejected = results.filter(
				(res) =>
					res.status === 400 &&
					res.json.error?.code === "DISCOUNT_MAX_USES_REACHED",
			);
			expect(succeeded).toHaveLength(1);
			expect(rejected).toHaveLength(4);
		});

		it("blocks concurrent interval switch and POST /subscription_items from creating mixed billing intervals", async () => {
			const { customer, phone } = await newCustomer();
			const { price: monthlyA } = await createPrice(
				10_000,
				Price.RECURRING,
				BillingInterval.MONTH,
			);
			const { price: monthlyB } = await createPrice(
				20_000,
				Price.RECURRING,
				BillingInterval.MONTH,
			);
			const { price: yearly } = await createPrice(
				100_000,
				Price.RECURRING,
				BillingInterval.YEAR,
			);
			const sub = await post<{ id: string }>("/subscriptions", {
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				items: [{ price_id: monthlyA.id, quantity: 1 }],
			});
			const listRes = await app.request<{
				data: { id: string; status: string; amount_due: number }[];
			}>("GET", `/invoices?subscription_id=${sub.id}&limit=10`);
			const firstInv = listRes.json.data[0]!;
			const openInv =
				firstInv.status === "DRAFT"
					? await post<{ id: string; amount_due: number }>(
							`/invoices/${firstInv.id}/finalize`,
							{},
						)
					: firstInv;
			const pi = await post<{ id: string }>("/payment_intents", {
				customer_id: customer.id,
				invoice_id: openInv.id,
				amount: openInv.amount_due,
				currency: Currency.KES,
				phone_number: `+${phone}`,
			});
			await post(`/payment_intents/${pi.id}/confirm`, {});
			await app.waitFor(
				async () =>
					(
						await app.request<{ status: string }>(
							"GET",
							`/invoices/${openInv.id}`,
						)
					).json,
				(inv) => inv.status === "PAID",
			);

			await Promise.all([
				app.request("PUT", `/subscriptions/${sub.id}`, {
					items: [{ price_id: yearly.id, quantity: 1 }],
					proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
				}),
				app.request("POST", "/subscription_items", {
					subscription_id: sub.id,
					price_id: monthlyB.id,
					quantity: 1,
				}),
			]);

			const { rows } = await app.database.pool.query<{
				billing_interval: string;
				billing_interval_count: number;
			}>(
				`select distinct p.billing_interval, p.billing_interval_count
				 from subscription_items si
				 join prices p on p.id = si.price_id
				 where si.subscription_id = $1 and si.ended_at is null`,
				[stripPrefix(sub.id)],
			);
			expect(rows).toHaveLength(1);
		});
	},
);

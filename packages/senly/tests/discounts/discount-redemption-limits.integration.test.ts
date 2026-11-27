import { BillingInterval, Currency, Price, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";

import {
	billingAppUnavailable,
	DIALECTS,
	startBillingApp,
	type BillingApp,
} from "./billing-app";

type Json = string | number | boolean | null | Json[] | JsonObject;
type JsonObject = { [key: string]: Json | undefined };

type Subscription = { id: string };
type Invoice = {
	id: string;
	status: string;
	subtotal: number;
	discount: number;
	total: number;
};
type ApiFailure = { error: { code: string; status: number } };

const PRO_MONTHLY = 150_000;
const SAVE10_OFF = 15_000;
const KES_1_350 = PRO_MONTHLY - SAVE10_OFF;

const describeLive =
	billingAppUnavailable() === null ? describe : describe.skip;

describeLive.each(DIALECTS)("discount redemption limits on %s", (dialect) => {
	let app: BillingApp;
	let priceId: string;
	let seq = 0;

	beforeAll(async () => {
		app = await startBillingApp(dialect);
		const product = await created<{ id: string }>("/products", {
			name: "Pro",
			type: Product.SERVICE,
		});
		priceId = (
			await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: PRO_MONTHLY,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			})
		).id;
	}, 600_000);

	afterAll(async () => {
		await app?.teardown();
	}, 120_000);

	const created = async <T>(path: string, body: JsonObject): Promise<T> => {
		const result = await app.request<T>("POST", path, body);
		expect([200, 201], JSON.stringify(result.json)).toContain(result.status);
		return result.json;
	};

	const newCustomer = () => {
		seq += 1;
		return created<{ id: string }>("/customers", {
			email: `limits-${seq}-${crypto.randomUUID().slice(0, 8)}@example.com`,
			first_name: "Wanjiku",
			phone_number: `+2547${String(seq).padStart(8, "0")}`,
		});
	};

	const newDiscount = (extra: JsonObject = {}) => {
		seq += 1;
		return created<{ id: string }>("/discounts", {
			code: `SAVE10-${seq}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`,
			type: "PERCENTAGE",
			percent_off: 10,
			minimum_amount: 0,
			maximum_discount_amount: 0,
			applies_to_all_products: true,
			applies_to_all_prices: true,
			...extra,
		});
	};

	const subscribe = (customerId: string, discountId: string) =>
		app.request<Subscription & ApiFailure>("POST", "/subscriptions", {
			customer_id: customerId,
			items: [{ price_id: priceId, quantity: 1 }],
			collection_method: "SEND_INVOICE",
			days_until_due: 7,
			discount_id: discountId,
		});

	const invoicesOf = async (subscriptionId: string) => {
		const result = await app.request<{ data: Invoice[] }>(
			"GET",
			`/invoices?subscription_id=${subscriptionId}&limit=100`,
		);
		expect(result.status, JSON.stringify(result.json)).toBe(200);
		return result.json.data;
	};

	const redemptionCount = async (discountId: string) => {
		const [row] = await app.rows<{ n: number | string }>(
			"select count(*) as n from discount_redemptions where discount_id = ?",
			[stripPrefix(discountId)],
		);
		return Number(row?.n);
	};

	const invoiceTotals = async (subscriptions: Subscription[]) =>
		(
			await Promise.all(
				subscriptions.map(async (subscription) =>
					(await invoicesOf(subscription.id)).map((invoice) => invoice.total),
				),
			)
		).flat();

	it("20 subscription creates at once on a limit-1 code make one KES 1,350 invoice and refuse the other 19", async () => {
		const discount = await newDiscount({ max_uses: 1 });
		const customers = await Promise.all(
			Array.from({ length: 20 }, () => newCustomer()),
		);

		const results = await Promise.all(
			customers.map((customer) => subscribe(customer.id, discount.id)),
		);

		const accepted = results.filter((result) => result.status === 201);
		const refused = results.filter((result) => result.status !== 201);
		expect({
			redemptions: await redemptionCount(discount.id),
			invoiceTotals: await invoiceTotals(accepted.map((result) => result.json)),
			refusedStatuses: refused.map((result) => result.status),
			refusedCodes: [...new Set(refused.map((r) => r.json.error?.code))],
		}).toEqual({
			redemptions: 1,
			invoiceTotals: [KES_1_350],
			refusedStatuses: Array.from({ length: 19 }, () => 400),
			refusedCodes: ["DISCOUNT_MAX_USES_REACHED"],
		});
	}, 180_000);

	it("20 trial subscription creates at once on a limit-1 code accept one and refuse the other 19 and every later create", async () => {
		const product = await created<{ id: string }>("/products", {
			name: "Pro trial",
			type: Product.SERVICE,
		});
		const trialPrice = await created<{ id: string }>("/prices", {
			product_id: product.id,
			unit_amount: PRO_MONTHLY,
			currency: Currency.KES,
			type: Price.RECURRING,
			billing_interval: BillingInterval.MONTH,
			billing_interval_count: 1,
			trial_period_days: 14,
		});
		const discount = await newDiscount({ max_uses: 1 });
		const customers = await Promise.all(
			Array.from({ length: 21 }, () => newCustomer()),
		);
		const subscribeTrial = (customerId: string) =>
			app.request<Subscription & ApiFailure>("POST", "/subscriptions", {
				customer_id: customerId,
				items: [{ price_id: trialPrice.id, quantity: 1 }],
				collection_method: "SEND_INVOICE",
				days_until_due: 7,
				discount_id: discount.id,
			});

		const results = await Promise.all(
			customers.slice(0, 20).map((customer) => subscribeTrial(customer.id)),
		);
		const later = await subscribeTrial(customers[20]!.id);

		const refused = results.filter((result) => result.status !== 201);
		expect({
			accepted: results.filter((result) => result.status === 201).length,
			refusedStatuses: refused.map((result) => result.status),
			refusedCodes: [...new Set(refused.map((r) => r.json.error?.code))],
			later: [later.status, later.json.error?.code],
		}).toEqual({
			accepted: 1,
			refusedStatuses: Array.from({ length: 19 }, () => 400),
			refusedCodes: ["DISCOUNT_MAX_USES_REACHED"],
			later: [400, "DISCOUNT_MAX_USES_REACHED"],
		});
	}, 180_000);

	it("10 requests at once from one customer on a one-use-per-customer code give one redemption", async () => {
		const discount = await newDiscount();
		const customer = await newCustomer();

		const results = await Promise.all(
			Array.from({ length: 10 }, () => subscribe(customer.id, discount.id)),
		);

		const accepted = results.filter((result) => result.status === 201);
		expect(await redemptionCount(discount.id)).toBe(1);
		const totals = await invoiceTotals(accepted.map((result) => result.json));
		expect(totals.filter((total) => total === KES_1_350)).toHaveLength(1);
	}, 180_000);

	it("a limit-1 code used on an invoice that is then voided can be used one more time", async () => {
		const discount = await newDiscount({ max_uses: 1 });
		const first = await subscribe((await newCustomer()).id, discount.id);
		expect(first.status, JSON.stringify(first.json)).toBe(201);
		const [firstInvoice] = await invoicesOf(first.json.id);
		expect(firstInvoice?.total).toBe(KES_1_350);
		const whileUsed = await subscribe((await newCustomer()).id, discount.id);
		expect(whileUsed.status).toBe(400);

		const voided = await app.request(
			"POST",
			`/invoices/${firstInvoice!.id}/void`,
			{},
		);
		expect(voided.status, JSON.stringify(voided.json)).toBe(200);
		const again = await subscribe((await newCustomer()).id, discount.id);
		const afterAgain = await subscribe((await newCustomer()).id, discount.id);

		expect(again.status, JSON.stringify(again.json)).toBe(201);
		expect(await invoiceTotals([again.json])).toEqual([KES_1_350]);
		expect(afterAgain.status).toBe(400);
		expect(await redemptionCount(discount.id)).toBe(1);
	}, 180_000);

	it("a 0.4% discount on Pro takes off KES 6", async () => {
		const discount = await newDiscount({ percent_off: 0.4 });

		const subscription = await subscribe((await newCustomer()).id, discount.id);

		expect(subscription.status, JSON.stringify(subscription.json)).toBe(201);
		const [invoice] = await invoicesOf(subscription.json.id);
		expect(invoice).toMatchObject({
			subtotal: PRO_MONTHLY,
			discount: 600,
			total: PRO_MONTHLY - 600,
		});
	}, 120_000);

	it("a maximum discount of 0 takes KES 150 off Pro and a maximum of KES 100 takes KES 100 off", async () => {
		const uncapped = await newDiscount({ maximum_discount_amount: 0 });
		const capped = await newDiscount({
			currency: Currency.KES,
			maximum_discount_amount: 10_000,
		});

		const withoutCap = await subscribe((await newCustomer()).id, uncapped.id);
		const withCap = await subscribe((await newCustomer()).id, capped.id);

		expect(withoutCap.status, JSON.stringify(withoutCap.json)).toBe(201);
		expect(withCap.status, JSON.stringify(withCap.json)).toBe(201);
		const [uncappedInvoice] = await invoicesOf(withoutCap.json.id);
		const [cappedInvoice] = await invoicesOf(withCap.json.id);
		expect({
			uncapped: uncappedInvoice?.discount,
			capped: cappedInvoice?.discount,
		}).toEqual({ uncapped: 15_000, capped: 10_000 });
	}, 120_000);

	it("a used-up code on subscription create returns a 400 with a discount error code", async () => {
		const discount = await newDiscount({ max_uses: 1 });
		const first = await subscribe((await newCustomer()).id, discount.id);
		expect(first.status, JSON.stringify(first.json)).toBe(201);

		const refused = await subscribe((await newCustomer()).id, discount.id);

		expect(refused.status).toBe(400);
		expect(refused.json.error.code).toMatch(/^DISCOUNT_/);
	}, 120_000);
});

import { BillingInterval, Currency, Price, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type {
	JsonObject,
	TestClockApp,
} from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();

type Resource = { id: string };
type Link = Resource & {
	token: string;
	active: boolean;
	allow_promotion_codes: boolean;
	metadata: JsonObject;
};
type Failure = { error: { code: string } };
type LinkEventData = {
	payment_link: Link;
	previous_attributes?: JsonObject;
};

describe.skipIf(skip !== null)(
	"payment link refusals, turning off and events (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;
		let oneTime: Resource;
		let monthly: Resource;
		let yearly: Resource;

		beforeAll(async () => {
			app = await createTestClockApp();
			const product = await created<Resource>("/products", {
				name: "Team plan",
				type: Product.SERVICE,
			});
			oneTime = await created<Resource>("/prices", {
				product_id: product.id,
				unit_amount: 50_000,
				currency: Currency.KES,
				type: Price.ONE_TIME,
			});
			monthly = await created<Resource>("/prices", {
				product_id: product.id,
				unit_amount: 30_000,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
			yearly = await created<Resource>("/prices", {
				product_id: product.id,
				unit_amount: 300_000,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.YEAR,
				billing_interval_count: 1,
			});
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		async function created<T>(path: string, body: JsonObject): Promise<T> {
			const result = await app.request<T>("POST", path, body);
			expect(
				[200, 201],
				`${path}: ${result.status} ${JSON.stringify(result.json)}`,
			).toContain(result.status);
			return result.json;
		}

		const linkBody = (
			priceIds: string[],
			extra: JsonObject = {},
		): JsonObject => ({
			line_items: priceIds.map((price_id) => ({ price_id, quantity: 1 })),
			success_url: "/thanks",
			cancel_url: "/cancel",
			checkout: { base_url: "https://shop.example.co.ke" },
			...extra,
		});

		const openSession = (token: string) =>
			app.request<{ id: string } & Partial<Failure>>(
				"POST",
				`/payment_links/public/${token}/sessions`,
				{ email: "wanjiru@example.co.ke", name: "Wanjiru Kamau" },
			);

		const sessionsOf = async (linkId: string) => {
			const { rows } = await app.database.pool.query<{ count: string }>(
				"select count(*) from checkout_sessions where payment_link_id = $1",
				[linkId.replace(/^plink_/, "")],
			);
			return Number(rows[0]?.count);
		};

		test("each creation refusal and each unknown-link refusal returns its own code", async () => {
			const mixed = await app.request<Failure>(
				"POST",
				"/payment_links",
				linkBody([oneTime.id, monthly.id]),
			);
			const trialOnOneTime = await app.request<Failure>(
				"POST",
				"/payment_links",
				linkBody([oneTime.id], { trial_period_days: 7 }),
			);
			const mixedIntervals = await app.request<Failure>(
				"POST",
				"/payment_links",
				linkBody([monthly.id, yearly.id]),
			);
			const unknownToken = await openSession(
				"plink_pub_doesNotExist0000000000000000",
			);
			const unknownId = `plink_${crypto.randomUUID()}`;
			const retrieved = await app.request<Failure>(
				"GET",
				`/payment_links/${unknownId}`,
			);
			const updated = await app.request<Failure>(
				"POST",
				`/payment_links/${unknownId}`,
				{ active: false },
			);

			expect({
				mixed: [mixed.status, mixed.json.error.code],
				trialOnOneTime: [trialOnOneTime.status, trialOnOneTime.json.error.code],
				mixedIntervals: [mixedIntervals.status, mixedIntervals.json.error.code],
				unknownToken: [unknownToken.status, unknownToken.json.error?.code],
				retrieved: [retrieved.status, retrieved.json.error.code],
				updated: [updated.status, updated.json.error.code],
			}).toEqual({
				mixed: [400, "PAYMENT_LINK_PRICE_MIX"],
				trialOnOneTime: [400, "PAYMENT_LINK_TRIAL_NOT_ALLOWED"],
				mixedIntervals: [400, "PRICE_BILLING_INTERVAL_MISMATCH"],
				unknownToken: [404, "PAYMENT_LINK_NOT_FOUND"],
				retrieved: [404, "PAYMENT_LINK_NOT_FOUND"],
				updated: [404, "PAYMENT_LINK_NOT_FOUND"],
			});

			const { rows } = await app.database.pool.query<{ count: string }>(
				"select count(*) from payment_links",
			);
			expect(Number(rows[0]?.count)).toBe(0);
		}, 120_000);

		test("public payment links show package totals for the ordered quantity", async () => {
			const product = await created<Resource>("/products", {
				name: "Request packs",
				type: Product.SERVICE,
			});
			const price = await created<Resource>("/prices", {
				product_id: product.id,
				currency: Currency.KES,
				unit_amount: 10000,
				type: Price.ONE_TIME,
				pricing_model: "PACKAGE",
				transform_quantity: { divide_by: 100, round: "NEAREST" },
			});
			const link = await created<Link>(
				"/payment_links",
				linkBody([price.id], {
					line_items: [{ price_id: price.id, quantity: 120 }],
				}),
			);
			const view = await app.request(
				"GET",
				`/payment_links/public/${link.token}`,
			);
			expect(view.json).toMatchObject({
				currency: "KES",
				amount_total: 10000,
				line_items: [{ quantity: 120, unit_amount: null, amount: 10000 }],
			});
		});

		test("a turned-off link refuses a new session and accepts one again once turned on", async () => {
			const link = await created<Link>(
				"/payment_links",
				linkBody([oneTime.id]),
			);
			expect(await sessionsOf(link.id)).toBe(0);

			const first = await openSession(link.token);
			expect(first.status, JSON.stringify(first.json)).toBe(201);
			expect(await sessionsOf(link.id)).toBe(1);

			const off = await app.request<Link>("POST", `/payment_links/${link.id}`, {
				active: false,
			});
			expect([off.status, off.json.active]).toEqual([200, false]);

			const refused = await openSession(link.token);
			expect([refused.status, refused.json.error?.code]).toEqual([
				409,
				"PAYMENT_LINK_INACTIVE",
			]);
			expect(await sessionsOf(link.id)).toBe(1);

			const on = await app.request<Link>("POST", `/payment_links/${link.id}`, {
				active: true,
			});
			expect([on.status, on.json.active]).toEqual([200, true]);

			const accepted = await openSession(link.token);
			expect(accepted.status, JSON.stringify(accepted.json)).toBe(201);
			expect(await sessionsOf(link.id)).toBe(2);
		}, 120_000);

		test("the created and updated events carry the link and the old values of every changed field", async () => {
			const link = await created<Link>(
				"/payment_links",
				linkBody([oneTime.id], {
					allow_promotion_codes: false,
					metadata: { campaign: "launch" },
				}),
			);

			const createdEvents = (await app.events("payment_link.created")).filter(
				(row) => row.object_id === link.id.replace(/^plink_/, ""),
			);
			expect(createdEvents).toHaveLength(1);
			// SAFETY: payment_link.created events carry the LinkEventData payload shape.
			const createdData = createdEvents[0]?.data as LinkEventData;
			expect(createdData.payment_link).toMatchObject({
				id: link.id,
				active: true,
				allow_promotion_codes: false,
				metadata: { campaign: "launch" },
			});
			expect(createdData.previous_attributes).toBeUndefined();

			const changed = await app.request<Link>(
				"POST",
				`/payment_links/${link.id}`,
				{
					active: false,
					allow_promotion_codes: true,
					metadata: { campaign: "relaunch" },
				},
			);
			expect(changed.status, JSON.stringify(changed.json)).toBe(200);

			const noChange = await app.request<Link>(
				"POST",
				`/payment_links/${link.id}`,
				{ active: false },
			);
			expect(noChange.status).toBe(200);

			const updatedEvents = (await app.events("payment_link.updated")).filter(
				(row) => row.object_id === link.id.replace(/^plink_/, ""),
			);
			expect(updatedEvents).toHaveLength(1);
			// SAFETY: payment_link.updated events carry the LinkEventData payload shape.
			const updatedData = updatedEvents[0]?.data as LinkEventData;
			expect(updatedData.payment_link).toMatchObject({
				id: link.id,
				active: false,
				allow_promotion_codes: true,
				metadata: { campaign: "relaunch" },
			});
			expect(updatedData.previous_attributes).toEqual({
				active: true,
				allow_promotion_codes: false,
				metadata: { campaign: "launch" },
			});
		}, 120_000);
	},
);

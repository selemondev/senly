import { createSenly } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as z from "zod";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

import type { CheckoutSessionSummary } from "../src/lanes/domain/contract";
import {
	readCheckoutSessionDetail,
	readCheckoutSessionSummary,
} from "../src/lanes/domain/read";
import type { DomainContext } from "../src/lanes/domain/read";
import {
	createCheckoutSession,
	expireCheckoutSession,
} from "../src/lanes/domain/write";
import type {
	CheckoutSessionSummaryOf,
	DomainWriteCallable,
	DomainWriteCallables,
} from "../src/lanes/domain/write";
import { rejection } from "./support/rejection";

const SESSION_ID = "cs_0199a0a0-0000-7000-8000-000000000030";
const CUSTOMER_ID = "cus_0199a0a0-0000-7000-8000-000000000031";
const PRICE_ID = "price_0199a0a0-0000-7000-8000-000000000032";

const BODY = {
	customerId: CUSTOMER_ID,
	lineItems: [{ priceId: PRICE_ID, quantity: 2 }],
	successPath: "/checkout/success",
	cancelPath: "/checkout/cancel",
	idempotencyKey: "studio-7f3a",
};

const summary: CheckoutSessionSummary = {
	id: SESSION_ID,
	customerId: CUSTOMER_ID,
	customerName: "Ada Lovelace",
	customerEmail: "ada@example.com",
	mode: "PAYMENT",
	status: "OPEN",
	pastExpiry: false,
	amount: 3_000,
	currency: "KES",
	itemCount: 1,
	linkUrl: null,
	paymentIntentId: null,
	subscriptionId: null,
	expiresAt: "2023-11-15T00:13:20.000Z",
	completedAt: null,
	createdAt: "2023-11-14T22:13:20.000Z",
	paymentLinkId: null,
	metadata: null,
	items: [{ productName: "Pro Monthly", quantity: 2 }],
};

const refuse: DomainWriteCallable = async () => {
	throw new Error("not under test here");
};

type Step = "checkout.sessions.create" | "checkout.sessions.expire" | "summary";

const checkoutApi = (
	answers: Partial<Record<Exclude<Step, "summary">, DomainWriteCallable>>,
) => {
	const calls: Array<{
		op: Step;
		context?: Parameters<DomainWriteCallable>[0];
	}> = [];
	const record =
		(op: Exclude<Step, "summary">): DomainWriteCallable =>
		async (context) => {
			calls.push({ op, context });
			const answer = answers[op];
			if (answer === undefined) throw new Error(`${op} was not expected`);
			return answer(context);
		};
	const api: DomainWriteCallables = {
		customers: { create: refuse, update: refuse, delete: refuse },
		webhookDeliveries: { replay: refuse },
		products: {
			create: refuse,
			update: refuse,
			delete: refuse,
			benefits: { attach: refuse, detach: refuse },
		},
		prices: {
			create: refuse,
			update: refuse,
			archive: refuse,
			tiers: { create: refuse },
		},
		discounts: { create: refuse, update: refuse, delete: refuse },
		invoices: {
			create: refuse,
			update: refuse,
			finalize: refuse,
			void: refuse,
			markUncollectible: refuse,
		},
		invoiceItems: {
			create: refuse,
			retrieve: refuse,
			update: refuse,
			delete: refuse,
		},
		subscriptions: {
			update: refuse,
			cancel: refuse,
			pause: refuse,
			resume: refuse,
		},
		checkout: {
			sessions: {
				create: record("checkout.sessions.create"),
				expire: record("checkout.sessions.expire"),
			},
		},
		meters: { create: refuse, update: refuse, usage: refuse },
		meterEvents: { create: refuse },
		paymentMethods: {
			create: refuse,
			update: refuse,
			attach: refuse,
			detach: refuse,
			delete: refuse,
		},
		benefits: { create: refuse, update: refuse, delete: refuse },
	};
	const summaryOf: CheckoutSessionSummaryOf = async (sessionId) => {
		calls.push({ op: "summary", context: { params: { id: sessionId } } });
		return summary;
	};
	return {
		api,
		summaryOf,
		calls,
		ops: () => calls.map((call) => call.op),
		sent: () => calls.find((call) => call.op !== "summary")?.context,
	};
};

describe("checkout session writes", () => {
	it("creates a payment session with the key as a header and no link config without a base", async () => {
		const { api, summaryOf, sent, calls } = checkoutApi({
			"checkout.sessions.create": async () => ({ id: SESSION_ID }),
		});
		expect(await createCheckoutSession(api, BODY, summaryOf)).toEqual(summary);
		expect(sent()).toEqual({
			body: {
				mode: "PAYMENT",
				customer_id: CUSTOMER_ID,
				line_items: [{ price_id: PRICE_ID, quantity: 2 }],
				success_url: "/checkout/success",
				cancel_url: "/checkout/cancel",
			},
			headers: { "idempotency-key": "studio-7f3a" },
		});
		expect(calls.map((call) => [call.op, call.context?.params?.id])).toEqual([
			["checkout.sessions.create", undefined],
			["summary", SESSION_ID],
		]);
	});

	it("sends the link base as checkout.base_url only when one is given", async () => {
		const { api, summaryOf, sent } = checkoutApi({
			"checkout.sessions.create": async () => ({ id: SESSION_ID }),
		});
		await createCheckoutSession(
			api,
			{ ...BODY, linkBaseUrl: "https://pay.example.co.ke" },
			summaryOf,
		);
		expect(sent()?.body).toMatchObject({
			checkout: { base_url: "https://pay.example.co.ke" },
		});
	});

	it("expires by the path id alone", async () => {
		const { api, summaryOf, sent, ops } = checkoutApi({
			"checkout.sessions.expire": async () => ({ id: SESSION_ID }),
		});
		await expireCheckoutSession(api, SESSION_ID, summaryOf);
		expect(sent()).toEqual({ params: { id: SESSION_ID } });
		expect(ops()).toEqual(["checkout.sessions.expire", "summary"]);
	});

	it("refuses a bad body and a malformed id before any callable", async () => {
		const { api, summaryOf, calls } = checkoutApi({});
		expect(
			(
				await rejection(() =>
					createCheckoutSession(api, { ...BODY, lineItems: [] }, summaryOf),
				)
			).code,
		).toBe("invalid_input");
		expect(
			(await rejection(() => expireCheckoutSession(api, "cs_nope", summaryOf)))
				.code,
		).toBe("unknown_checkout_session");
		expect(calls).toEqual([]);
	});
});

const writeSkip = integrationUnavailableReason() ?? redisUnavailableReason();

describe.skipIf(writeSkip !== null)(
	"checkout session writes (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let cache: TestRedis;
		let client: Redis;
		let senly: {
			$context: Promise<DomainContext>;
			$api: DomainWriteCallables;
			$queues: Promise<Record<string, { close(): Promise<void> }> | undefined>;
		};
		let ctx: DomainContext;
		let summaryOf: CheckoutSessionSummaryOf;
		let ada = "";
		let oneTimePriceId = "";
		let recurringPriceId = "";
		let sessionId = "";

		const rowId = (publicId: string) => publicId.replace(/^[a-z]+_/, "");

		const createdId = async (pending: Promise<unknown>): Promise<string> =>
			z.object({ id: z.string() }).parse(await pending).id;

		const sessionCount = async () =>
			(
				await kit.pool.query<{ count: number }>(
					"select count(*)::int as count from checkout_sessions where customer_id = $1",
					[rowId(ada)],
				)
			).rows[0]?.count;

		const createBody = (priceId: string, idempotencyKey: string) => ({
			customerId: ada,
			lineItems: [{ priceId, quantity: 2 }],
			successPath: "/checkout/success",
			cancelPath: "/checkout/cancel",
			linkBaseUrl: "https://pay.example.co.ke",
			idempotencyKey,
		});

		beforeAll(async () => {
			kit = await createTestDatabase();
			cache = await createTestRedis();
			process.env.SENLY_STUDIO = "1";
			process.env.NODE_ENV = "development";
			process.env.SENLY_SECRET = "studio-checkout-writes-test-secret";
			client = new Redis({ host: cache.host, port: cache.port });

			// SAFETY: integration harness passes a real pg Pool and ioredis client into createSenly and narrows the returned handle to the fields read by this test.
			senly = createSenly({
				version: "2026-11-26",
				appName: "studio-checkout-writes-test",
				baseURL: "http://127.0.0.1:4983",
				database: kit.pool,
				// SAFETY: ioredis Redis satisfies the structural client interface expected by ioRedisAdapter across workspace type versions.
				redis: ioRedisAdapter({ client: client as never }),
			} as never) as never;

			ctx = await senly.$context;
			summaryOf = (id) => readCheckoutSessionSummary(ctx, id, new Date());

			ada = (
				await kit.internalAdapter.createCustomer({
					email: "ada@example.com",
					first_name: "Ada",
					last_name: "Lovelace",
				})
			).id;
			const setupId = await createdId(
				senly.$api.products.create({ body: { name: "Setup" } }),
			);
			const growthId = await createdId(
				senly.$api.products.create({ body: { name: "Growth" } }),
			);
			oneTimePriceId = await createdId(
				senly.$api.prices.create({
					body: {
						product_id: setupId,
						type: "ONE_TIME",
						unit_amount: 1_500,
						currency: "KES",
					},
				}),
			);
			recurringPriceId = await createdId(
				senly.$api.prices.create({
					body: {
						product_id: growthId,
						type: "RECURRING",
						unit_amount: 2_500,
						currency: "KES",
						billing_interval: "MONTH",
						billing_interval_count: 1,
					},
				}),
			);
		}, 240_000);

		afterAll(async () => {
			const queues = await senly?.$queues;
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			client?.disconnect();
			await cache?.teardown();
			await kit?.teardown();
		});

		it("creates one payment session per idempotency key, linked under the given base", async () => {
			const created = await createCheckoutSession(
				senly.$api,
				createBody(oneTimePriceId, "k1"),
				summaryOf,
			);
			expect(created).toMatchObject({
				mode: "PAYMENT",
				status: "OPEN",
				amount: 3_000,
				itemCount: 1,
				customerName: "Ada Lovelace",
				pastExpiry: false,
			});
			expect(created.linkUrl?.startsWith("https://pay.example.co.ke/")).toBe(
				true,
			);
			sessionId = created.id;

			const replayed = await createCheckoutSession(
				senly.$api,
				createBody(oneTimePriceId, "k1"),
				summaryOf,
			);
			expect(replayed.id).toBe(sessionId);
			expect(await sessionCount()).toBe(1);
		});

		it("reads the session's priced lines, its created event and no payment intent", async () => {
			const detail = await readCheckoutSessionDetail(
				ctx,
				sessionId,
				new Date(),
			);
			expect(detail.lineItems).toMatchObject([
				{ productName: "Setup", unitAmount: 1_500, quantity: 2, amount: 3_000 },
			]);
			expect(detail.timeline.map((event) => event.type)).toEqual([
				"checkout_session.created",
			]);
			expect(detail.paymentIntent).toBe(null);
		});

		it("expires an open session once, and refuses the second expire", async () => {
			const expired = await expireCheckoutSession(
				senly.$api,
				sessionId,
				summaryOf,
			);
			expect(expired.status).toBe("EXPIRED");
			const row = await kit.pool.query<{ status: string }>(
				"select status from checkout_sessions where id = $1",
				[rowId(sessionId)],
			);
			expect(row.rows[0]?.status).toBe("EXPIRED");
			const events = await kit.pool.query<{ type: string }>(
				`select "type" from "events" where "object_id" = $1 order by "created_at"`,
				[rowId(sessionId)],
			);
			expect(events.rows.map((event) => event.type)).toEqual([
				"checkout_session.created",
				"checkout_session.expired",
			]);

			const again = await rejection(() =>
				expireCheckoutSession(senly.$api, sessionId, summaryOf),
			);
			expect(again.code).toBe("checkout_session_not_open");
		});

		it("refuses a recurring price in payment mode without making a session", async () => {
			const refused = await rejection(() =>
				createCheckoutSession(
					senly.$api,
					createBody(recurringPriceId, "k2"),
					summaryOf,
				),
			);
			expect(refused.code).toBe("invalid_input");
			expect(await sessionCount()).toBe(1);
		});

		it("keeps the fixed fee when metered tiers supply the checkout currency and charges zero for the meter alone", async () => {
			const meter = await createdId(
				senly.$api.meters.create({
					body: {
						name: "API calls",
						slug: "api_calls",
						event_name: "api.call",
						aggregation: "COUNT",
					},
				}),
			);
			const product = await createdId(
				senly.$api.products.create({ body: { name: "API calls" } }),
			);
			const price = await createdId(
				senly.$api.prices.create({
					body: {
						product_id: product,
						type: "METERED",
						meter_id: meter,
						pricing_model: "TIERED",
						usage_aggregation: "COUNT",
						billing_interval: "MONTH",
						billing_interval_count: 1,
						currency: "USD",
						currency_options: { KES: { unit_amount: null } },
					},
				}),
			);
			await senly.$api.prices.tiers.create({
				params: { price_id: price },
				body: {
					tiers: [
						{
							up_to: 10,
							unit_amount: 2,
							currency_options: { KES: { unit_amount: 300 } },
						},
						{
							up_to: null,
							unit_amount: 1,
							currency_options: { KES: { unit_amount: 250 } },
						},
					],
				},
			});
			const metered = { price_id: price, quantity: 1 };
			const base = {
				mode: "SUBSCRIPTION",
				currency: "KES",
				customer_id: ada,
				success_url: "/thanks",
				cancel_url: "/cancel",
			};
			const mixed = await createdId(
				senly.$api.checkout.sessions.create({
					headers: { "idempotency-key": "mixed-metered" },
					body: {
						...base,
						line_items: [{ price_id: recurringPriceId, quantity: 1 }, metered],
					},
				}),
			);
			const detail = await readCheckoutSessionDetail(ctx, mixed, new Date());
			expect(detail.session).toMatchObject({ amount: 2_500, currency: "KES" });
			expect(detail.totals).toMatchObject({ total: 2_500, currency: "KES" });
			expect(detail.lineItems).toMatchObject([
				{ priceId: recurringPriceId, amount: 2_500, currency: "KES" },
				{ priceId: price, unitAmount: null, amount: 0, currency: "KES" },
			]);

			const discount = await createdId(
				senly.$api.discounts.create({
					body: {
						code: "CALLS10",
						type: "PERCENTAGE",
						percent_off: 10,
						minimum_amount: 0,
						maximum_discount_amount: 0,
						applies_to_all_products: true,
						applies_to_all_prices: true,
					},
				}),
			);
			const meterOnly = await createdId(
				senly.$api.checkout.sessions.create({
					headers: { "idempotency-key": "meter-only" },
					body: {
						...base,
						line_items: [metered],
						discounts: [{ discount_id: discount }],
					},
				}),
			);
			const discounted = await readCheckoutSessionDetail(
				ctx,
				meterOnly,
				new Date(),
			);
			expect(discounted.discount?.id).toBe(discount);
			expect(discounted.invoice).toBeNull();
			expect(discounted.totals).toMatchObject({
				subtotal: 0,
				total: 0,
				currency: "KES",
			});
		}, 30_000);
	},
);

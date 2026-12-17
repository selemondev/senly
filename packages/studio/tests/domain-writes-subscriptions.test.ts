import { createSenly } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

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

import type {
	SubscriptionCancelResult,
	SubscriptionSummary,
} from "../src/lanes/domain/contract";
import { StudioDomainError } from "../src/lanes/domain/errors";
import { readSubscriptionSummary } from "../src/lanes/domain/read";
import type { DomainContext } from "../src/lanes/domain/read";
import {
	cancelSubscription,
	keepSubscription,
	pauseSubscription,
	resumeSubscription,
} from "../src/lanes/domain/write";
import type {
	DomainWriteCallable,
	DomainWriteCallables,
	SubscriptionSummaryOf,
} from "../src/lanes/domain/write";
import { rejection } from "./support/rejection";

const SUBSCRIPTION_ID = "sub_0199a0a0-0000-7000-8000-000000000020";
const INVOICE_ID = "in_0199a0a0-0000-7000-8000-000000000021";

const summary: SubscriptionSummary = {
	id: SUBSCRIPTION_ID,
	customerId: "cus_0199a0a0-0000-7000-8000-000000000022",
	customerName: "Ada Lovelace",
	status: "ACTIVE",
	plan: null,
	collectionMethod: "SEND_INVOICE",
	cancelAtPeriodEnd: false,
	canceledAt: null,
	currentPeriodStart: "2023-11-14T22:13:20.000Z",
	currentPeriodEnd: "2023-12-14T22:13:20.000Z",
	trialEnd: null,
	createdAt: "2023-11-14T22:13:20.000Z",
};

const answered = { id: SUBSCRIPTION_ID, object: "subscription" };

const apiError = (
	statusCode: number,
	errorCode: string,
	message: string,
): Error =>
	Object.assign(new Error(message), {
		name: "ENDPOINT_ERROR",
		cause: Object.assign(new Error(message), { statusCode, errorCode }),
	});

const refuse: DomainWriteCallable = async () => {
	throw new Error("not under test here");
};

type Step =
	| "subscriptions.update"
	| "subscriptions.cancel"
	| "subscriptions.pause"
	| "subscriptions.resume"
	| "summary";

const subscriptionApi = (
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
			update: record("subscriptions.update"),
			cancel: record("subscriptions.cancel"),
			pause: record("subscriptions.pause"),
			resume: record("subscriptions.resume"),
		},
		checkout: { sessions: { create: refuse, expire: refuse } },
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
	const summaryOf: SubscriptionSummaryOf = async (subscriptionId) => {
		calls.push({ op: "summary", context: { params: { id: subscriptionId } } });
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

const answer = async () => answered;

const PRODUCT_ID = "prod_0199a0a0-0000-7000-8000-000000000023";

const answeredRow = {
	...answered,
	currency: "KES",
	customer_id: summary.customerId,
	status: "CANCELED",
	items: [
		{
			id: "si_0199a0a0-0000-7000-8000-000000000024",
			object: "subscription_item",
			subscription_id: SUBSCRIPTION_ID,
			price: {
				id: "price_0199a0a0-0000-7000-8000-000000000025",
				object: "price",
				product_id: PRODUCT_ID,
				type: "RECURRING",
				unit_amount: 700,
				currency: "USD",
				currency_options: { KES: { unit_amount: 2_500 } },
				transform_quantity: { divide_by: 100, round: "NEAREST" },
				billing_interval: "MONTH",
				billing_interval_count: 1,
			},
			quantity: 120,
			created_at: 1_700_000_000,
		},
	],
	collection_method: "SEND_INVOICE",
	cancel_at_period_end: false,
	canceled_at: 1_701_000_000,
	current_period_start: 1_700_000_000,
	current_period_end: 1_702_592_000,
	trial_start: null,
	trial_end: null,
	ended_at: 1_701_000_000,
	paused_at: null,
	resumes_at: null,
	billing_time_zone: "Africa/Nairobi",
	billing_cycle_anchor: 1_700_000_000,
	days_until_due: null,
	created_at: 1_700_000_000,
};

const summaryFromAnswer: SubscriptionSummary = {
	id: SUBSCRIPTION_ID,
	customerId: summary.customerId,
	customerName: null,
	status: "CANCELED",
	plan: {
		productName: PRODUCT_ID,
		unitAmount: 2_500,
		quantity: 120,
		billedQuantity: 1,
		amount: 2_500,
		itemCount: 1,
		usageOnly: false,
		currency: "KES",
		interval: "MONTH",
		intervalCount: 1,
	},
	collectionMethod: "SEND_INVOICE",
	cancelAtPeriodEnd: false,
	canceledAt: "2023-11-26T12:00:00.000Z",
	currentPeriodStart: "2023-11-14T22:13:20.000Z",
	currentPeriodEnd: "2023-12-14T22:13:20.000Z",
	trialEnd: null,
	createdAt: "2023-11-14T22:13:20.000Z",
};

const unreadable: SubscriptionSummaryOf = async () => {
	throw new StudioDomainError("domain_unavailable", "the row read failed");
};

describe("subscription writes without an instance", () => {
	it("cancels at period end with no credit asked, whatever the body says", async () => {
		const { api, summaryOf, sent, ops } = subscriptionApi({
			"subscriptions.cancel": async () => ({
				...answered,
				proration_credit: null,
			}),
		});

		const result = await cancelSubscription(
			api,
			SUBSCRIPTION_ID,
			{ atPeriodEnd: true, prorate: true },
			summaryOf,
		);

		expect(sent()).toEqual({
			params: { id: SUBSCRIPTION_ID },
			body: { cancel_at_period_end: true, prorate: false, refund: false },
		});
		expect(result).toEqual({
			subscription: summary,
			credit: null,
			refund: null,
		});
		expect(ops()).toEqual(["subscriptions.cancel", "summary"]);
	});

	it("cancels now with the credit asked for, and reads the credit off the answer", async () => {
		const { api, summaryOf, sent } = subscriptionApi({
			"subscriptions.cancel": async () => ({
				...answered,
				proration_credit: {
					invoice_id: INVOICE_ID,
					invoice_number: "INV-0000ABCD",
					amount: 1_250,
					currency: "KES",
				},
			}),
		});

		const result = await cancelSubscription(
			api,
			SUBSCRIPTION_ID,
			{ atPeriodEnd: false, prorate: true },
			summaryOf,
		);

		expect(sent()?.body).toEqual({
			cancel_at_period_end: false,
			prorate: true,
			refund: false,
		});
		expect(result.credit).toEqual({
			invoiceId: INVOICE_ID,
			invoiceNumber: "INV-0000ABCD",
			amount: 1_250,
			currency: "KES",
		});
	});

	it("cancels now without a credit when none is asked for", async () => {
		const { api, summaryOf, sent } = subscriptionApi({
			"subscriptions.cancel": answer,
		});

		const result = await cancelSubscription(
			api,
			SUBSCRIPTION_ID,
			{ atPeriodEnd: false, prorate: false },
			summaryOf,
		);

		expect(sent()?.body).toEqual({
			cancel_at_period_end: false,
			prorate: false,
			refund: false,
		});
		expect(result.credit).toBeNull();
	});

	it("keeps a subscription by clearing the scheduled cancel and nothing else", async () => {
		const { api, summaryOf, sent, ops } = subscriptionApi({
			"subscriptions.update": answer,
		});

		expect(await keepSubscription(api, SUBSCRIPTION_ID, summaryOf)).toEqual(
			summary,
		);
		expect(sent()).toEqual({
			params: { id: SUBSCRIPTION_ID },
			body: { cancel_at_period_end: false },
		});
		expect(ops()).toEqual(["subscriptions.update", "summary"]);
	});

	it("pauses with the invoice behaviour chosen and never a resume date", async () => {
		const cases: Array<[string, string]> = [
			["draft", "KEEP_AS_DRAFT"],
			["void", "VOID"],
			["uncollectible", "MARK_UNCOLLECTIBLE"],
		];
		for (const [invoices, behaviour] of cases) {
			const { api, summaryOf, sent } = subscriptionApi({
				"subscriptions.pause": answer,
			});

			expect(
				await pauseSubscription(
					api,
					SUBSCRIPTION_ID,
					{ invoices, resumes_at: 1_900_000_000 },
					summaryOf,
				),
			).toEqual(summary);
			expect(sent(), invoices).toEqual({
				params: { id: SUBSCRIPTION_ID },
				body: { pause_behavior: behaviour },
			});
		}
	});

	it("resumes with prorations only when asked, and never invoices at once", async () => {
		const cases: Array<[boolean, Record<string, string>]> = [
			[true, { proration_behavior: "CREATE_PRORATIONS" }],
			[false, {}],
		];
		for (const [billRestOfPeriod, body] of cases) {
			const { api, summaryOf, sent } = subscriptionApi({
				"subscriptions.resume": answer,
			});

			expect(
				await resumeSubscription(
					api,
					SUBSCRIPTION_ID,
					{ billRestOfPeriod, proration_behavior: "ALWAYS_INVOICE" },
					summaryOf,
				),
			).toEqual(summary);
			expect(sent(), String(billRestOfPeriod)).toEqual({
				params: { id: SUBSCRIPTION_ID },
				body,
			});
		}
	});

	it("refuses a bad body before any callable", async () => {
		const { api, summaryOf, calls } = subscriptionApi({});

		for (const write of [
			() =>
				cancelSubscription(
					api,
					SUBSCRIPTION_ID,
					{ atPeriodEnd: true },
					summaryOf,
				),
			() =>
				cancelSubscription(
					api,
					SUBSCRIPTION_ID,
					{ atPeriodEnd: "yes", prorate: false },
					summaryOf,
				),
			() =>
				pauseSubscription(
					api,
					SUBSCRIPTION_ID,
					{ invoices: "delete" },
					summaryOf,
				),
			() => pauseSubscription(api, SUBSCRIPTION_ID, undefined, summaryOf),
			() => resumeSubscription(api, SUBSCRIPTION_ID, {}, summaryOf),
		]) {
			expect((await rejection(write)).code).toBe("invalid_input");
		}
		expect(calls).toEqual([]);
	});

	it("refuses a malformed subscription id before any callable", async () => {
		const { api, summaryOf, calls } = subscriptionApi({});

		for (const write of [
			() =>
				cancelSubscription(
					api,
					"sub_nope",
					{ atPeriodEnd: true, prorate: false },
					summaryOf,
				),
			() => keepSubscription(api, "sub_nope", summaryOf),
			() =>
				pauseSubscription(api, "sub_nope", { invoices: "draft" }, summaryOf),
			() =>
				resumeSubscription(
					api,
					"sub_nope",
					{ billRestOfPeriod: false },
					summaryOf,
				),
		]) {
			expect((await rejection(write)).code).toBe("unknown_subscription");
		}
		expect(calls).toEqual([]);
	});

	it("reports each refusal in the lane's code and the api's words, and reads nothing after", async () => {
		const cases: Array<{
			step: Exclude<Step, "summary">;
			refusal: [number, string];
			run: (
				api: DomainWriteCallables,
				summaryOf: SubscriptionSummaryOf,
			) => Promise<SubscriptionCancelResult | SubscriptionSummary>;
			code: string;
		}> = [
			{
				step: "subscriptions.cancel",
				refusal: [400, "SUBSCRIPTION_ALREADY_CANCELED"],
				run: (api, summaryOf) =>
					cancelSubscription(
						api,
						SUBSCRIPTION_ID,
						{ atPeriodEnd: false, prorate: false },
						summaryOf,
					),
				code: "subscription_already_canceled",
			},
			{
				step: "subscriptions.cancel",
				refusal: [400, "PRORATION_CREDIT_NOT_SUPPORTED"],
				run: (api, summaryOf) =>
					cancelSubscription(
						api,
						SUBSCRIPTION_ID,
						{ atPeriodEnd: false, prorate: true },
						summaryOf,
					),
				code: "proration_credit_not_supported",
			},
			{
				step: "subscriptions.update",
				refusal: [400, "SUBSCRIPTION_ALREADY_CANCELED"],
				run: (api, summaryOf) =>
					keepSubscription(api, SUBSCRIPTION_ID, summaryOf),
				code: "subscription_already_canceled",
			},
			{
				step: "subscriptions.pause",
				refusal: [409, "INVALID_STATUS_TRANSITION"],
				run: (api, summaryOf) =>
					pauseSubscription(
						api,
						SUBSCRIPTION_ID,
						{ invoices: "draft" },
						summaryOf,
					),
				code: "subscription_status_changed",
			},
			{
				step: "subscriptions.resume",
				refusal: [400, "SUBSCRIPTION_NOT_PAUSED"],
				run: (api, summaryOf) =>
					resumeSubscription(
						api,
						SUBSCRIPTION_ID,
						{ billRestOfPeriod: false },
						summaryOf,
					),
				code: "subscription_status_changed",
			},
			{
				step: "subscriptions.resume",
				refusal: [404, "SUBSCRIPTION_NOT_FOUND"],
				run: (api, summaryOf) =>
					resumeSubscription(
						api,
						SUBSCRIPTION_ID,
						{ billRestOfPeriod: false },
						summaryOf,
					),
				code: "unknown_subscription",
			},
		];

		for (const { step, refusal, run, code } of cases) {
			const sentence = `the api's sentence for ${refusal[1]}`;
			const { api, summaryOf, ops } = subscriptionApi({
				[step]: async () => {
					throw apiError(refusal[0], refusal[1], sentence);
				},
			});

			const error = await rejection(() => run(api, summaryOf));

			expect(error.code, `${step} ${refusal[1]}`).toBe(code);
			expect(error.message).toBe(sentence);
			expect(ops()).toEqual([step]);
		}
	});

	it("refuses to put an answer that is not a subscription on the wire", async () => {
		const notOne = async () => ({ object: "list", data: [] });
		const { api, summaryOf, ops } = subscriptionApi({
			"subscriptions.cancel": notOne,
			"subscriptions.pause": notOne,
		});

		for (const write of [
			() =>
				cancelSubscription(
					api,
					SUBSCRIPTION_ID,
					{ atPeriodEnd: true, prorate: false },
					summaryOf,
				),
			() =>
				pauseSubscription(
					api,
					SUBSCRIPTION_ID,
					{ invoices: "draft" },
					summaryOf,
				),
		]) {
			expect((await rejection(write)).code).toBe("write_failed");
		}
		expect(ops()).not.toContain("summary");
	});

	it("answers an action that happened from its own answer when the row read fails", async () => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const credit = {
			invoice_id: INVOICE_ID,
			invoice_number: "INV-0000ABCD",
			amount: 1_250,
			currency: "KES",
		};
		const { api } = subscriptionApi({
			"subscriptions.cancel": async () => ({
				...answeredRow,
				proration_credit: credit,
			}),
			"subscriptions.update": async () => answeredRow,
			"subscriptions.pause": async () => answeredRow,
			"subscriptions.resume": async () => answeredRow,
		});

		try {
			expect(
				await cancelSubscription(
					api,
					SUBSCRIPTION_ID,
					{ atPeriodEnd: false, prorate: true },
					unreadable,
				),
			).toEqual({
				subscription: summaryFromAnswer,
				credit: {
					invoiceId: INVOICE_ID,
					invoiceNumber: "INV-0000ABCD",
					amount: 1_250,
					currency: "KES",
				},
				refund: null,
			});
			for (const [action, run] of [
				["keep", () => keepSubscription(api, SUBSCRIPTION_ID, unreadable)],
				[
					"pause",
					() =>
						pauseSubscription(
							api,
							SUBSCRIPTION_ID,
							{ invoices: "draft" },
							unreadable,
						),
				],
				[
					"resume",
					() =>
						resumeSubscription(
							api,
							SUBSCRIPTION_ID,
							{ billRestOfPeriod: false },
							unreadable,
						),
				],
			] as const) {
				expect(await run(), action).toEqual(summaryFromAnswer);
			}
			expect(logged).toHaveBeenCalledWith(
				expect.stringContaining("the row read failed"),
			);
		} finally {
			logged.mockRestore();
		}
	});

	it("leaves the plan out of that answer when an item's price does not carry one", async () => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const { api } = subscriptionApi({
			"subscriptions.pause": async () => ({
				...answeredRow,
				items: [{ ...answeredRow.items[0], price: "price_1" }],
			}),
		});

		try {
			expect(
				await pauseSubscription(
					api,
					SUBSCRIPTION_ID,
					{ invoices: "draft" },
					unreadable,
				),
			).toEqual({ ...summaryFromAnswer, plan: null });
		} finally {
			logged.mockRestore();
		}
	});

	it("keeps the row read's error when the answer is too thin to stand in for the row", async () => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const { api } = subscriptionApi({
			"subscriptions.cancel": async () => ({
				...answered,
				status: "CANCELED",
				cancel_at_period_end: false,
				canceled_at: 1_701_000_000,
				cancel_at: null,
			}),
		});

		try {
			const error = await rejection(() =>
				cancelSubscription(
					api,
					SUBSCRIPTION_ID,
					{ atPeriodEnd: false, prorate: false },
					unreadable,
				),
			);
			expect(error.message).toBe("the row read failed");
		} finally {
			logged.mockRestore();
		}
	});
});

const writeSkip = integrationUnavailableReason() ?? redisUnavailableReason();

describe.skipIf(writeSkip !== null)(
	"subscription writes (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let cache: TestRedis;
		let client: Redis;
		let senly: {
			$context: Promise<DomainContext>;
			$api: DomainWriteCallables & {
				products: { create: DomainWriteCallable };
				prices: { create: DomainWriteCallable };
			};
			$queues: Promise<Record<string, { close(): Promise<void> }> | undefined>;
		};
		let summaryOf: SubscriptionSummaryOf;
		let ada = "";
		let priceId = "";
		let next = 0;

		const rowId = (publicId: string) => publicId.replace(/^[a-z]+_/, "");

		const seed = async (
			status: string,
			daysUntilDue: number | null = null,
		): Promise<string> => {
			next += 1;
			const id = `0199a0a0-0001-7000-8000-${String(next).padStart(12, "0")}`;
			await kit.pool.query(
				`insert into subscriptions
				 (currency, id, customer_id, status, collection_method, days_until_due,
				  current_period_start, current_period_end, metadata, created_at, updated_at)
				 values ('KES', $1, $2, $3, 'SEND_INVOICE', $4,
				  date_trunc('milliseconds', now() - interval '10 days'),
				  date_trunc('milliseconds', now() + interval '20 days'), '{}', now(), now())`,
				[id, rowId(ada), status, daysUntilDue],
			);
			await kit.pool.query(
				`insert into subscription_items
				 (id, subscription_id, price_id, quantity, metadata, created_at, updated_at)
				 values (gen_random_uuid(), $1, $2, 1, '{}', now(), now())`,
				[id, rowId(priceId)],
			);
			return `sub_${id}`;
		};

		const row = async (subscriptionId: string) =>
			(
				await kit.pool.query<{
					status: string;
					cancel_at_period_end: boolean;
					canceled_at: Date | null;
					paused_at: Date | null;
					payment_method_id: string | null;
				}>(
					`select status, cancel_at_period_end, canceled_at, paused_at, payment_method_id
					 from subscriptions where id = $1`,
					[rowId(subscriptionId)],
				)
			).rows[0];

		const events = async (subscriptionId: string) =>
			(
				await kit.pool.query<{ type: string }>(
					`select "type" from "events" where "object_id" = $1 order by "created_at"`,
					[rowId(subscriptionId)],
				)
			).rows.map((event) => event.type);

		const openInvoice = async (
			subscriptionId: string,
			amount: number,
			finalize = true,
		) => {
			// SAFETY: invoices.create returns an invoice object containing id and number.
			const invoice = (await senly.$api.invoices.create({
				body: {
					customer_id: ada,
					subscription_id: subscriptionId,
					currency: "KES",
				},
			})) as { id: string; number: string };
			await senly.$api.invoiceItems.create({
				body: {
					invoice_id: invoice.id,
					price_id: priceId,
					description: "Growth",
					quantity: 1,
					unit_amount: amount,
					currency: "KES",
				},
			});
			await kit.pool.query(
				`update invoices
				 set period_start = s.current_period_start,
				  period_end = s.current_period_end
				 from subscriptions s
				 where invoices.id = $1 and s.id = $2`,
				[rowId(invoice.id), rowId(subscriptionId)],
			);
			if (finalize) {
				await senly.$api.invoices.finalize({
					params: { id: invoice.id },
					body: {},
				});
			}
			return invoice;
		};

		beforeAll(async () => {
			kit = await createTestDatabase();
			cache = await createTestRedis();
			process.env.SENLY_STUDIO = "1";
			process.env.NODE_ENV = "development";
			process.env.SENLY_SECRET = "studio-subscription-writes-test-secret";
			client = new Redis({ host: cache.host, port: cache.port });

			// SAFETY: createSenly accepts the pg Pool and redis adapter here and exposes $context, $api, and $queues with the declared test shapes.
			senly = createSenly({
				version: "2026-11-26",
				appName: "studio-subscription-writes-test",
				baseURL: "http://127.0.0.1:4983",
				database: kit.pool,
				// SAFETY: ioredis client satisfies the structural client contract expected by ioRedisAdapter.
				redis: ioRedisAdapter({ client: client as never }),
			} as never) as never;

			const ctx = await senly.$context;
			summaryOf = (subscriptionId) =>
				readSubscriptionSummary(ctx, subscriptionId);

			ada = (
				await kit.internalAdapter.createCustomer({
					email: "ada@example.com",
					first_name: "Ada",
					last_name: "Lovelace",
				})
			).id;
			// SAFETY: products.create returns a product record containing id.
			const product = (await senly.$api.products.create({
				body: { name: "Growth" },
			})) as { id: string };
			// SAFETY: prices.create returns a price record containing id.
			priceId = (
				(await senly.$api.prices.create({
					body: {
						product_id: product.id,
						type: "RECURRING",
						unit_amount: 2_500,
						currency: "KES",
						billing_interval: "MONTH",
						billing_interval_count: 1,
					},
				})) as { id: string }
			).id;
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

		it("schedules a cancel at period end, leaving the subscription active", async () => {
			const id = await seed("ACTIVE");

			const result = await cancelSubscription(
				senly.$api,
				id,
				{ atPeriodEnd: true, prorate: true },
				summaryOf,
			);

			expect(result).toMatchObject({
				subscription: {
					id,
					status: "ACTIVE",
					cancelAtPeriodEnd: true,
					customerName: "Ada Lovelace",
					plan: { productName: "Growth", unitAmount: 2_500 },
				},
				credit: null,
			});
			expect(await row(id)).toMatchObject({
				status: "ACTIVE",
				cancel_at_period_end: true,
			});
			expect(await events(id)).toEqual(["subscription.updated"]);
		});

		it("cancels now without a credit", async () => {
			const id = await seed("ACTIVE");

			const result = await cancelSubscription(
				senly.$api,
				id,
				{ atPeriodEnd: false, prorate: false },
				summaryOf,
			);

			expect(result.subscription.status).toBe("CANCELED");
			expect(result.subscription.canceledAt).not.toBeNull();
			expect(result.credit).toBeNull();
			expect((await row(id))?.status).toBe("CANCELED");
		});

		it("pauses and resumes, each through its own event", async () => {
			const id = await seed("ACTIVE");

			const paused = await pauseSubscription(
				senly.$api,
				id,
				{ invoices: "void" },
				summaryOf,
			);
			expect(paused.status).toBe("PAUSED");
			expect((await row(id))?.paused_at).not.toBeNull();

			const resumed = await resumeSubscription(
				senly.$api,
				id,
				{ billRestOfPeriod: false },
				summaryOf,
			);
			expect(resumed.status).toBe("ACTIVE");
			expect(await events(id)).toEqual([
				"subscription.paused",
				"subscription.resumed",
			]);
		});

		it("keeps a subscription that is charged automatically and has no payment method", async () => {
			const id = await seed("ACTIVE");
			await cancelSubscription(
				senly.$api,
				id,
				{ atPeriodEnd: true, prorate: false },
				summaryOf,
			);

			const kept = await keepSubscription(senly.$api, id, summaryOf);

			expect(kept).toMatchObject({
				status: "ACTIVE",
				collectionMethod: "SEND_INVOICE",
				cancelAtPeriodEnd: false,
				canceledAt: null,
			});
			expect(await row(id)).toMatchObject({
				cancel_at_period_end: false,
				canceled_at: null,
				payment_method_id: null,
			});
		});

		it("cancels now with a credit on the draft invoice, and names that invoice", async () => {
			const id = await seed("ACTIVE");
			const invoice = await openInvoice(id, 2_500, false);
			await kit.pool.query(
				`update invoices
				 set period_start = s.current_period_start,
				  period_end = s.current_period_end, auto_advance = true
				 from subscriptions s
				 where invoices.id = $1 and s.id = $2`,
				[rowId(invoice.id), rowId(id)],
			);

			const result = await cancelSubscription(
				senly.$api,
				id,
				{ atPeriodEnd: false, prorate: true },
				summaryOf,
			);

			const lines = await kit.pool.query<{ amount: number }>(
				`select amount from invoice_line_items
				 where invoice_id = $1 and description = 'Cancellation proration credit'`,
				[rowId(invoice.id)],
			);
			expect(lines.rows).toHaveLength(1);
			expect(result.subscription.status).toBe("CANCELED");
			expect(result.credit).toEqual({
				invoiceId: invoice.id,
				invoiceNumber: invoice.number,
				amount: -(lines.rows[0]?.amount ?? 0),
				currency: "KES",
			});
			expect(result.credit?.amount).toBeGreaterThan(0);
		});

		it("cancels an incomplete subscription now", async () => {
			const id = await seed("INCOMPLETE");

			const result = await cancelSubscription(
				senly.$api,
				id,
				{ atPeriodEnd: false, prorate: false },
				summaryOf,
			);

			expect(result.subscription.status).toBe("CANCELED");
			expect((await row(id))?.status).toBe("CANCELED");
		});

		it("cancels a trial now with the credit asked for, crediting nothing", async () => {
			const id = await seed("TRIALING");

			const result = await cancelSubscription(
				senly.$api,
				id,
				{ atPeriodEnd: false, prorate: true },
				summaryOf,
			);

			expect(result).toMatchObject({
				subscription: { status: "CANCELED" },
				credit: null,
			});
			expect((await row(id))?.status).toBe("CANCELED");
		});

		it("reports each SDK refusal in the lane's code, leaving the rows as they were", async () => {
			const canceled = await seed("CANCELED");
			const active = await seed("ACTIVE");
			const trialing = await seed("TRIALING");
			const unpaid = await seed("UNPAID");
			const underpaid = await seed("ACTIVE");
			await openInvoice(underpaid, 1_000);

			const cases: Array<
				[() => Promise<SubscriptionCancelResult | SubscriptionSummary>, string]
			> = [
				[
					() =>
						cancelSubscription(
							senly.$api,
							canceled,
							{ atPeriodEnd: false, prorate: false },
							summaryOf,
						),
					"subscription_already_canceled",
				],
				[
					() =>
						pauseSubscription(
							senly.$api,
							canceled,
							{ invoices: "draft" },
							summaryOf,
						),
					"subscription_already_canceled",
				],
				[
					() =>
						resumeSubscription(
							senly.$api,
							active,
							{ billRestOfPeriod: false },
							summaryOf,
						),
					"subscription_status_changed",
				],
				[
					() =>
						pauseSubscription(
							senly.$api,
							trialing,
							{ invoices: "draft" },
							summaryOf,
						),
					"subscription_status_changed",
				],
				[
					() =>
						pauseSubscription(
							senly.$api,
							`sub_0199a0a0-0009-7000-8000-000000000009`,
							{ invoices: "draft" },
							summaryOf,
						),
					"unknown_subscription",
				],
				[
					() =>
						cancelSubscription(
							senly.$api,
							unpaid,
							{ atPeriodEnd: true, prorate: false },
							summaryOf,
						),
					"subscription_status_changed",
				],
				[
					() => keepSubscription(senly.$api, canceled, summaryOf),
					"subscription_already_canceled",
				],
				[
					() =>
						cancelSubscription(
							senly.$api,
							underpaid,
							{ atPeriodEnd: false, prorate: true },
							summaryOf,
						),
					"proration_credit_not_supported",
				],
			];
			for (const [index, [run, code]] of cases.entries()) {
				const error = await rejection(run);
				expect(error.code, `case ${index}: ${error.message}`).toBe(code);
			}
			expect((await row(unpaid))?.cancel_at_period_end).toBe(false);
			expect((await row(underpaid))?.status).toBe("ACTIVE");
			expect((await row(canceled))?.status).toBe("CANCELED");
			expect((await row(trialing))?.status).toBe("TRIALING");
		});
	},
);

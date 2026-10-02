import { createSenly } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
/**
 * The subscription reads against a real instance. Products, prices, invoices
 * and the pause go through `$api`; subscriptions, items, seats and payment
 * intents are inserted as rows, because the SDK's own writers for them need a
 * payment method and an M-Pesa push. The ids are written in creation order,
 * as uuidv7 would give them, so the lists' newest-first order is observable.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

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

import {
	customerListQuerySchema,
	subscriptionListQuerySchema,
} from "../src/lanes/domain/contract";
import type {
	SubscriptionList,
	SubscriptionListQueryInput,
} from "../src/lanes/domain/contract";
import { StudioDomainError } from "../src/lanes/domain/errors";
import {
	readCustomers,
	readSubscriptionDetail,
	readSubscriptions,
	readSubscriptionSummary,
} from "../src/lanes/domain/read";
import type { DomainContext } from "../src/lanes/domain/read";

const skip = integrationUnavailableReason() ?? redisUnavailableReason();

const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

type Callable = (context: {
	body?: unknown;
	params?: Record<string, string>;
}) => Promise<unknown>;

const rejection = async (
	run: () => Promise<unknown>,
): Promise<StudioDomainError> => {
	try {
		await run();
	} catch (error) {
		if (error instanceof StudioDomainError) return error;
		throw error;
	}
	throw new Error("expected the read to reject, but it resolved");
};

/** The columns hold the bare uuid, not the prefixed public id. */
const rowId = (publicId: string) => publicId.replace(/^[a-z]+_/, "");

/** A uuidv7-shaped id whose order is `n`'s: later rows sort after earlier. */
const orderedUuid = (family: number, n: number): string =>
	`0199a0a0-${String(family).padStart(4, "0")}-7000-8000-${String(n).padStart(12, "0")}`;

describe.skipIf(skip !== null)(
	"studio domain reads subscriptions (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let cache: TestRedis;
		let client: Redis;
		let senly: {
			$context: Promise<DomainContext>;
			$api: {
				products: { create: Callable };
				prices: { create: Callable };
				invoices: { create: Callable };
				subscriptions: { pause: Callable };
			};
			$queues: Promise<Record<string, { close(): Promise<void> }> | undefined>;
		};
		let ctx: DomainContext;
		let ada = "";
		let bob = "";
		let cy = "";
		const CY_PAYMENTS = 2_000;
		const prices: Record<string, string> = {};
		const products: Record<string, string> = {};
		/** Subscriptions by role, oldest first: seated, trial, bare. */
		const subs: Record<string, string> = {};
		const items: Record<string, string> = {};
		const invoices: string[] = [];
		const intents: string[] = [];
		const seats: string[] = [];

		const list = (
			input: SubscriptionListQueryInput,
		): Promise<SubscriptionList> =>
			readSubscriptions(ctx, subscriptionListQuerySchema.parse(input));
		const ids = (page: SubscriptionList): string[] =>
			page.data.map((row) => row.id);
		const sub = (role: string): string => {
			const id = subs[role];
			if (id === undefined) throw new Error(`no ${role} subscription seeded`);
			return id;
		};

		beforeAll(async () => {
			kit = await createTestDatabase();
			cache = await createTestRedis();
			process.env.SENLY_STUDIO = "1";
			process.env.NODE_ENV = "development";
			client = new Redis({ host: cache.host, port: cache.port });

			// SAFETY: the instance's public type is `Payment`, which studio
			// never imports; the suite reaches its members structurally.
			senly = createSenly({
				appName: "studio-subscription-reads-test",
				baseURL: "http://127.0.0.1:4983",
				secret: "studio-subscription-reads-test-secret",
				database: kit.pool,
				// SAFETY: bridge ioredis' overloaded signatures onto the
				// adapter's structural client surface, as the core suites do.
				redis: ioRedisAdapter({ client: client as never }),
			} as never) as never;
			ctx = await senly.$context;

			ada = (
				await kit.internalAdapter.createCustomer({
					email: "ada@example.com",
					first_name: "Ada",
					last_name: "Lovelace",
				})
			).id;
			bob = (
				await kit.internalAdapter.createCustomer({
					email: "bob@example.com",
					first_name: "",
				})
			).id;

			const recurring = async (
				role: string,
				name: string,
				body: Record<string, unknown>,
			) => {
				const product = (await senly.$api.products.create({
					body: { name },
				})) as { id: string };
				products[role] = product.id;
				const price = (await senly.$api.prices.create({
					body: {
						product_id: product.id,
						type: "RECURRING",
						billing_interval_count: 1,
						...body,
					},
				})) as { id: string };
				prices[role] = price.id;
			};
			await recurring("growth", "Growth", {
				unit_amount: 2_500,
				billing_interval: "MONTH",
			});
			await recurring("seats", "Seats", {
				unit_amount: 900,
				billing_interval: "YEAR",
			});
			await recurring("legacy", "Legacy", {
				unit_amount: 1_000,
				billing_interval: "MONTH",
			});

			const insertSub = async (
				role: string,
				n: number,
				customer: string,
				columns: { status: string; cancelAtPeriodEnd?: boolean },
			) => {
				const id = orderedUuid(1, n);
				const trial = columns.status === "TRIALING";
				await kit.pool.query(
					`insert into subscriptions
					 (id, customer_id, status, cancel_at_period_end, trial_start, trial_end,
					  current_period_start, current_period_end, metadata, created_at, updated_at)
					 values ($1, $2, $3, $4,
					  case when $6 then now() - interval '2 days' end,
					  case when $6 then now() + interval '12 days' end,
					  now() - interval '2 days', now() + interval '28 days', '{}',
					  now() - make_interval(mins => 10 - $5::int), now())`,
					[
						id,
						rowId(customer),
						columns.status,
						columns.cancelAtPeriodEnd ?? false,
						n,
						trial,
					],
				);
				subs[role] = `sub_${id}`;
			};
			const insertItem = async (
				role: string,
				n: number,
				subRole: string,
				price: string,
				quantity: number,
			) => {
				const id = orderedUuid(2, n);
				await kit.pool.query(
					`insert into subscription_items
					 (id, subscription_id, price_id, quantity, metadata, created_at, updated_at)
					 values ($1, $2, $3, $4, '{}', now() - make_interval(mins => 10 - $5::int), now())`,
					[id, rowId(sub(subRole)), rowId(price), quantity, n],
				);
				items[role] = `si_${id}`;
			};

			await insertSub("seated", 1, ada, { status: "ACTIVE" });
			await insertSub("trial", 2, bob, {
				status: "TRIALING",
				cancelAtPeriodEnd: true,
			});
			await insertSub("bare", 3, ada, { status: "ACTIVE" });

			// Inserted seat item first so only the read's own order can put
			// the older Growth item first.
			await insertItem("seats", 2, "seated", prices.seats ?? "", 3);
			await insertItem("growth", 1, "seated", prices.growth ?? "", 1);
			await insertItem("legacy", 3, "trial", prices.legacy ?? "", 1);

			// Two assigned seats and a revoked one: the revoked seat is neither
			// counted nor listed.
			for (const [n, status] of [
				[1, "ASSIGNED"],
				[2, "REVOKED"],
				[3, "ASSIGNED"],
			] as const) {
				const id = orderedUuid(3, n);
				await kit.pool.query(
					`insert into subscription_seats
					 (id, subscription_item_id, external_seat_id, status, assigned_at,
					  revoked_at, created_at, updated_at)
					 values ($1, $2, $3, $4, now() - make_interval(hours => 10 - $5::int),
					  case when $6 then now() end, now(), now())`,
					[
						id,
						rowId(items.seats ?? ""),
						`user_${n}`,
						status,
						n,
						status === "REVOKED",
					],
				);
				if (status === "ASSIGNED") seats.push(`seat_${id}`);
			}

			// The Legacy product is soft-deleted after its subscription began:
			// the subscription still bills it and must still name it.
			await kit.pool.query(`update products set deleted = true where id = $1`, [
				rowId(products.legacy ?? ""),
			]);

			for (const customer of [ada, ada]) {
				const created = (await senly.$api.invoices.create({
					body: { customer_id: customer, subscription_id: sub("seated") },
				})) as { id: string };
				invoices.push(created.id);
			}
			await senly.$api.invoices.create({
				body: { customer_id: bob, subscription_id: sub("trial") },
			});

			for (const [hoursAgo, status] of [
				[2, "FAILED"],
				[1, "REQUIRES_CONFIRMATION"],
			] as const) {
				const inserted = await kit.pool.query<{ id: string }>(
					`insert into payment_intents
					 (id, customer_id, subscription_id, amount, currency, phone_number,
					  payment_provider, status, created_at, updated_at)
					 values (gen_random_uuid(), $1, $2, 2500, 'KES', '+254700000001',
					  'DARAJA', $4, now() - make_interval(hours => $3), now())
					 returning id`,
					[rowId(ada), rowId(sub("seated")), hoursAgo, status],
				);
				intents.push(`pi_${inserted.rows[0]?.id ?? ""}`);
			}

			// Ada has two completed payments, a pending one and a completed
			// refund: only the completed payments count as paid.
			for (const [amount, type, status] of [
				[2_500, "PAYMENT", "COMPLETED"],
				[1_000, "PAYMENT", "COMPLETED"],
				[700, "PAYMENT", "PENDING"],
				[500, "REFUND", "COMPLETED"],
			] as const) {
				await kit.pool.query(
					`insert into transactions
					 (id, customer_id, payment_intent_id, amount, currency, type, status,
					  payment_provider, provider_reference, created_at, updated_at)
					 values (gen_random_uuid(), $1, $2, $3, 'KES', $4, $5, 'DARAJA', 'SEED-' || gen_random_uuid(), now(), now())`,
					[rowId(ada), rowId(intents[0] ?? ""), amount, type, status],
				);
			}

			cy = (
				await kit.internalAdapter.createCustomer({
					email: "cy@example.com",
					first_name: "Cy",
				})
			).id;
			const cyIntent = await kit.pool.query<{ id: string }>(
				`insert into payment_intents
				 (id, customer_id, amount, currency, phone_number, payment_provider,
				  status, updated_at)
				 values (gen_random_uuid(), $1, 10, 'KES', '+254700000002', 'DARAJA',
				  'REQUIRES_CONFIRMATION', now())
				 returning id`,
				[rowId(cy)],
			);
			await kit.pool.query(
				`insert into transactions
				 (id, customer_id, payment_intent_id, amount, currency, type, status,
				  payment_provider, provider_reference, created_at, updated_at)
				 select gen_random_uuid(), $1, $2, n, 'KES', 'PAYMENT', 'COMPLETED',
				  'DARAJA', 'MANY-' || n, now(), now()
				 from generate_series(1, $3::int) as n`,
				[rowId(cy), cyIntent.rows[0]?.id, CY_PAYMENTS],
			);

			await senly.$api.subscriptions.pause({
				params: { id: sub("bare") },
				body: { pause_behavior: "VOID" },
			});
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

		it("lists newest first, naming the customer and the first item's plan", async () => {
			const page = await list({});

			expect(ids(page)).toEqual([sub("bare"), sub("trial"), sub("seated")]);
			expect(page.hasMore).toBe(false);
			expect(
				page.data.map((row) => [row.status, row.customerName, row.plan]),
			).toEqual([
				["PAUSED", "Ada Lovelace", null],
				[
					"TRIALING",
					"bob",
					{
						productName: "Legacy",
						unitAmount: 1_000,
						quantity: 1,
						amount: 1_000,
						itemCount: 1,
						usageOnly: false,
						currency: "KES",
						interval: "MONTH",
						intervalCount: 1,
					},
				],
				[
					"ACTIVE",
					"Ada Lovelace",
					{
						productName: "Growth",
						unitAmount: 2_500,
						quantity: 1,
						amount: 2_500,
						itemCount: 1,
						usageOnly: false,
						currency: "KES",
						interval: "MONTH",
						intervalCount: 1,
					},
				],
			]);
			expect(page.data[1]).toMatchObject({
				customerId: bob,
				collectionMethod: "CHARGE_AUTOMATICALLY",
				cancelAtPeriodEnd: true,
				canceledAt: null,
			});
			expect(page.data[1]?.trialEnd).toMatch(ISO);
			expect(page.data[1]?.currentPeriodEnd).toMatch(ISO);
			expect(page.data[2]?.trialEnd).toBeNull();
			expect(page.data[2]?.createdAt).toMatch(ISO);
		});

		it("filters on status and customer", async () => {
			expect(ids(await list({ status: "ACTIVE" }))).toEqual([sub("seated")]);
			expect(ids(await list({ status: "PAUSED" }))).toEqual([sub("bare")]);
			expect(ids(await list({ customer: ada }))).toEqual([
				sub("bare"),
				sub("seated"),
			]);
			expect(ids(await list({ customer: bob, status: "ACTIVE" }))).toEqual([]);
		});

		it("walks every subscription once across pages, both ways", async () => {
			const first = await list({ limit: 2 });
			expect(first.hasMore).toBe(true);
			const second = await list({
				limit: 2,
				startingAfter: first.data[1]?.id,
			});
			expect(second.hasMore).toBe(false);
			expect([...ids(first), ...ids(second)]).toEqual([
				sub("bare"),
				sub("trial"),
				sub("seated"),
			]);
			const back = await list({ limit: 2, endingBefore: sub("seated") });
			expect(ids(back)).toEqual([sub("bare"), sub("trial")]);
		});

		it("details a subscription with its items, seats, invoices and intents", async () => {
			const detail = await readSubscriptionDetail(ctx, sub("seated"));

			expect(detail.subscription).toMatchObject({
				id: sub("seated"),
				customerId: ada,
				customerName: "Ada Lovelace",
				status: "ACTIVE",
				plan: { productName: "Growth", unitAmount: 2_500 },
				trialStart: null,
				endedAt: null,
				pausedAt: null,
				resumesAt: null,
				daysUntilDue: null,
			});
			expect(detail.items).toEqual([
				{
					id: items.growth,
					priceId: prices.growth,
					productId: products.growth,
					productName: "Growth",
					unitAmount: 2_500,
					currency: "KES",
					interval: "MONTH",
					intervalCount: 1,
					quantity: 1,
					seats: { assigned: 0, list: [] },
				},
				{
					id: items.seats,
					priceId: prices.seats,
					productId: products.seats,
					productName: "Seats",
					unitAmount: 900,
					currency: "KES",
					interval: "YEAR",
					intervalCount: 1,
					quantity: 3,
					seats: {
						assigned: 2,
						list: [
							{
								id: seats[1],
								externalSeatId: "user_3",
								assignedAt: expect.stringMatching(ISO),
							},
							{
								id: seats[0],
								externalSeatId: "user_1",
								assignedAt: expect.stringMatching(ISO),
							},
						],
					},
				},
			]);
			expect(detail.invoices.map((invoice) => invoice.id)).toEqual([
				invoices[1],
				invoices[0],
			]);
			expect(detail.invoices[0]).toMatchObject({
				customerName: "Ada Lovelace",
				status: "DRAFT",
			});
			expect(detail.paymentIntents.map((intent) => intent.id)).toEqual([
				intents[1],
				intents[0],
			]);
			expect(detail.timeline).toEqual([]);
		});

		it("names a soft-deleted product and details a paused subscription's timeline", async () => {
			const trial = await readSubscriptionDetail(ctx, sub("trial"));
			expect(trial.items.map((item) => item.productName)).toEqual(["Legacy"]);
			expect(trial.subscription.trialStart).toMatch(ISO);
			expect(trial.invoices).toHaveLength(1);
			expect(trial.paymentIntents).toEqual([]);

			const bare = await readSubscriptionDetail(ctx, sub("bare"));
			expect(bare.subscription).toMatchObject({
				status: "PAUSED",
				plan: null,
			});
			expect(bare.subscription.pausedAt).toMatch(ISO);
			expect(bare.items).toEqual([]);
			expect(bare.timeline.map((event) => event.type)).toEqual([
				"subscription.paused",
			]);
		});

		it("reads one summary the way the list shows it", async () => {
			const page = await list({});
			expect(await readSubscriptionSummary(ctx, sub("trial"))).toEqual(
				page.data[1],
			);
		});

		it("snapshots each customer's newest subscription and what they have paid", async () => {
			const subscriptions = await list({});
			const statusOf = (id: string) =>
				subscriptions.data.find((row) => row.id === id)?.status;
			const page = await readCustomers(ctx, customerListQuerySchema.parse({}));
			const adaRow = page.data.find((row) => row.id === ada);
			const bobRow = page.data.find((row) => row.id === bob);
			expect(adaRow?.subscription).toEqual({
				id: sub("bare"),
				status: statusOf(sub("bare")),
				productName: null,
			});
			expect(adaRow?.totalPaid).toEqual({ amount: 3_500, currency: "KES" });
			expect(bobRow?.subscription).toEqual({
				id: sub("trial"),
				status: "TRIALING",
				productName: "Legacy",
			});
			expect(bobRow?.totalPaid).toEqual({ amount: 0, currency: "KES" });
		});

		it("carries the same snapshot on a searched page", async () => {
			const page = await readCustomers(
				ctx,
				customerListQuerySchema.parse({ search: "ada@" }),
			);
			expect(page.data[0]?.totalPaid.amount).toBe(3_500);
			expect(page.data[0]?.subscription?.id).toBe(sub("bare"));
		});

		it("totals every paying customer as the database groups and sums them", async () => {
			const { rows } = await kit.pool.query<{
				customer_id: string;
				paid: string;
			}>(
				`select customer_id, sum(amount)::text as paid from transactions
				 where status = 'COMPLETED' and type = 'PAYMENT'
				 group by customer_id`,
			);
			const page = await readCustomers(ctx, customerListQuerySchema.parse({}));
			const paying = page.data.filter((row) => row.totalPaid.amount > 0);
			expect(
				Object.fromEntries(
					paying.map((row) => [rowId(row.id), row.totalPaid.amount]),
				),
			).toEqual(
				Object.fromEntries(
					rows.map((row) => [row.customer_id, Number(row.paid)]),
				),
			);
			expect(paying.map((row) => row.id).sort()).toEqual([ada, cy].sort());
		});

		it("reads a customer's many payments as one summed row", async () => {
			const answered: Array<{ key: string | number; sum: number }> = [];
			const counting: DomainContext = {
				...ctx,
				adapter: {
					...ctx.adapter,
					sumBy: async (data) => {
						const groups = await ctx.adapter.sumBy(data);
						answered.push(...groups);
						return groups;
					},
				},
			};
			const page = await readCustomers(
				counting,
				customerListQuerySchema.parse({ search: "cy@" }),
			);
			expect(page.data[0]?.totalPaid).toEqual({
				amount: (CY_PAYMENTS * (CY_PAYMENTS + 1)) / 2,
				currency: "KES",
			});
			expect(answered).toEqual([
				{ key: rowId(cy), sum: (CY_PAYMENTS * (CY_PAYMENTS + 1)) / 2 },
			]);
		});

		it("rejects a malformed and a missing id as unknown_subscription", async () => {
			for (const id of [
				"sub_nope",
				`sub_${orderedUuid(9, 9)}`,
				items.growth ?? "",
			]) {
				for (const read of [readSubscriptionDetail, readSubscriptionSummary]) {
					const failure = await rejection(() => read(ctx, id));
					expect(failure.code, id).toBe("unknown_subscription");
				}
			}
		});
	},
);

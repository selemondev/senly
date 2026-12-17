import { ApiError, EndpointError } from "@senly/errors";
import {
	CollectionMethod,
	Currency,
	Discount,
	DiscountDuration,
	Price,
	Product,
	SubscriptionStatus,
} from "@senly/shared";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { updateSubscriptionItem } from "@/core/api/routes/subscription-items/index";
import {
	assignSubscriptionSeat,
	revokeSubscriptionSeat,
} from "@/core/api/routes/subscription-seats/index";
import { stripPrefix } from "@/core/db/utils";
import type { DiscountCreateRequest } from "@/core/schemas";
import {
	discountCreateRequestSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import { addBillingPeriods } from "@/core/subscriptions/billing-period";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});
const DAY_MS = 24 * 60 * 60 * 1000;

interface StressEndpointBody {
	id?: string;
}

type StressRequestBody = { external_seat_id: string } | { quantity: number };

type Outcome =
	| { ok: true; body: StressEndpointBody }
	| { ok: false; code: string; status: number };

const settle = async (
	operation: () => Promise<StressEndpointBody>,
): Promise<Outcome> => {
	try {
		return { ok: true, body: await operation() };
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		if (!(cause instanceof ApiError)) throw cause;
		return {
			ok: false,
			code: String(cause.errorCode),
			status: Number(cause.statusCode),
		};
	}
};

const mulberry32 = (seed: number) => {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
};

describe.skipIf(skip !== null)(
	"seats and discounts under stress (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;
		let seq = 0;

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = partialFake<PaymentContext & { requestId: string }>({
				options: { version: "2026-11-26" },
				version: "2026-11-26",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "seats-discounts-stress",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			});
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		// STRUCTURAL: invokes any better-call seat or subscription-item endpoint directly.
		const invoke = async (
			endpoint: unknown,
			input: {
				method: "POST" | "PUT" | "DELETE";
				body?: StressRequestBody;
				params?: Record<string, string>;
			},
		): Promise<StressEndpointBody> => {
			// SAFETY: better-call endpoints are callable directly with request parts and context.
			const direct = endpoint as DirectEndpoint;
			// SAFETY: passing asResponse: true makes better-call return a Response.
			const response = (await direct({
				...input,
				context,
				request: new Request("https://merchant.example.com", {
					method: input.method,
					headers: { "idempotency-key": crypto.randomUUID() },
				}),
				asResponse: true,
			})) as Response;
			// SAFETY: seat and subscription-item endpoints return JSON objects containing id.
			return (await response.json()) as StressEndpointBody;
		};

		const assign = (itemId: string, externalSeatId: string) =>
			settle(() =>
				invoke(assignSubscriptionSeat(rateLimiters), {
					method: "POST",
					params: { id: itemId },
					body: { external_seat_id: externalSeatId },
				}),
			);

		const revoke = (itemId: string, seatId: string) =>
			settle(() =>
				invoke(revokeSubscriptionSeat(rateLimiters), {
					method: "DELETE",
					params: { id: itemId, seatId },
				}),
			);

		const setQuantity = (itemId: string, quantity: number) =>
			settle(() =>
				invoke(updateSubscriptionItem(rateLimiters), {
					method: "PUT",
					params: { id: itemId },
					body: { quantity },
				}),
			);

		const seedPrice = async (unitAmount: number) => {
			seq += 1;
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Stress ${Date.now()}-${seq}`,
					type: Product.SERVICE,
				}),
			);
			return kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: unitAmount,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
		};

		const seedCustomer = () => {
			seq += 1;
			return kit.internalAdapter.createCustomer({
				email: `stress-${Date.now()}-${seq}@example.com`,
				first_name: "Njeri",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
		};

		const subscribe = (
			customerId: string,
			priceId: string,
			quantity: number,
			discountId?: string,
		) => {
			const input: Parameters<
				typeof kit.internalAdapter.createSubscription
			>[0] = {
				customer_id: customerId,
				items: [{ price_id: priceId, quantity }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			};
			if (discountId) {
				input.discount_id = discountId;
			}
			return kit.internalAdapter.createSubscription(input);
		};

		const seedItem = async (quantity: number) => {
			const price = await seedPrice(10_000);
			const customer = await seedCustomer();
			const subscription = await subscribe(customer.id, price.id, quantity);
			await kit.pool.query(
				`update subscriptions set status = $2 where id = $1`,
				[stripPrefix(subscription.id), SubscriptionStatus.ACTIVE],
			);
			const [item] =
				await kit.internalAdapter.findSubscriptionItemsBySubscription(
					subscription.id,
				);
			if (!item)
				throw new Error(`subscription ${subscription.id} has no items`);
			return item;
		};

		const seatState = async (itemId: string) => {
			const { rows } = await kit.pool.query<{
				quantity: number;
				assigned: string;
				distinct_assigned: string;
			}>(
				`select i.quantity,
				 (select count(*) from subscription_seats s where s.subscription_item_id = i.id and s.status = 'ASSIGNED') as assigned,
				 (select count(distinct external_seat_id) from subscription_seats s where s.subscription_item_id = i.id and s.status = 'ASSIGNED') as distinct_assigned
				 from subscription_items i where i.id = $1`,
				[stripPrefix(itemId)],
			);
			const row = rows[0];
			return {
				quantity: row?.quantity ?? 0,
				assigned: Number(row?.assigned ?? 0),
				distinctAssigned: Number(row?.distinct_assigned ?? 0),
			};
		};

		const seedDiscount = (overrides: Partial<DiscountCreateRequest>) => {
			seq += 1;
			return kit.internalAdapter.createDiscount(
				discountCreateRequestSchema.parse({
					code: `STRESS${Date.now()}${seq}`,
					type: Discount.PERCENTAGE,
					percent_off: 50,
					minimum_amount: 0,
					maximum_discount_amount: 0,
					max_uses_per_customer: 100,
					...overrides,
				}),
			);
		};

		const invoicesOf = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{
				discount: number;
				total: number;
			}>(
				"select discount::int, total::int from invoices where subscription_id = $1 order by created_at",
				[stripPrefix(subscriptionId)],
			);
			return rows;
		};

		const redemptionsOf = async (discountId: string) => {
			const { rows } = await kit.pool.query<{ n: string }>(
				"select count(*)::text as n from discount_redemptions where discount_id = $1",
				[stripPrefix(discountId)],
			);
			return Number(rows[0]?.n ?? 0);
		};

		const renew = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{ current_period_end: Date }>(
				"select current_period_end from subscriptions where id = $1",
				[stripPrefix(subscriptionId)],
			);
			const start = rows[0]?.current_period_end;
			if (!start) throw new Error(`subscription ${subscriptionId} not found`);
			await kit.pool.query(
				`update subscriptions set current_period_start = $2, current_period_end = $3 where id = $1`,
				[
					stripPrefix(subscriptionId),
					start,
					new Date(start.getTime() + 30 * DAY_MS),
				],
			);
			await kit.internalAdapter.createRenewalInvoice(subscriptionId);
		};

		test("50 concurrent assigns on a 10-seat item assign exactly 10", async () => {
			const item = await seedItem(10);

			const outcomes = await Promise.all(
				Array.from({ length: 50 }, (_, index) =>
					assign(item.id, `user_${index}`),
				),
			);

			expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(10);
			expect(
				outcomes.filter(
					(outcome) => !outcome.ok && outcome.code === "SEAT_LIMIT_REACHED",
				),
			).toHaveLength(40);
			expect(await seatState(item.id)).toEqual({
				quantity: 10,
				assigned: 10,
				distinctAssigned: 10,
			});
		}, 30_000);

		test("randomized concurrent assign, revoke and resize keep seats within quantity", async () => {
			const random = mulberry32(20_261_011);
			const item = await seedItem(4);
			const live = new Map<string, string>();

			for (let round = 0; round < 12; round += 1) {
				const operations = Array.from({ length: 8 }, () => {
					const roll = random();
					if (roll < 0.5) {
						const user = `user_${Math.floor(random() * 12)}`;
						return async () => {
							const outcome = await assign(item.id, user);
							if (outcome.ok) live.set(String(outcome.body.id), user);
							return outcome;
						};
					}
					if (roll < 0.8) {
						const seats = [...live.keys()];
						const seatId = seats[Math.floor(random() * seats.length)];
						return async () => {
							if (!seatId) return null;
							const outcome = await revoke(item.id, seatId);
							if (outcome.ok) live.delete(seatId);
							return outcome;
						};
					}
					const quantity = 1 + Math.floor(random() * 8);
					return () => setQuantity(item.id, quantity);
				});

				await Promise.all(operations.map((operation) => operation()));

				const state = await seatState(item.id);
				expect(state.assigned).toBeLessThanOrEqual(state.quantity);
				expect(state.assigned).toBe(live.size);
				expect(state.distinctAssigned).toBe(state.assigned);
			}
		}, 60_000);

		test("50 concurrent subscriptions redeem a max_uses=10 discount exactly 10 times", async () => {
			const price = await seedPrice(10_000);
			const discount = await seedDiscount({
				max_uses: 10,
				duration: DiscountDuration.FOREVER,
			});
			const customers = await Promise.all(
				Array.from({ length: 50 }, () => seedCustomer()),
			);

			const subscriptions = await Promise.all(
				customers.map((customer) =>
					subscribe(customer.id, price.id, 1, discount.id),
				),
			);

			const firstInvoices = await Promise.all(
				subscriptions.map(async (subscription) => {
					const [first] = await invoicesOf(subscription.id);
					return first;
				}),
			);
			expect(await redemptionsOf(discount.id)).toBe(10);
			expect(
				firstInvoices.filter((invoice) => invoice?.discount === 5_000),
			).toHaveLength(10);
			expect(
				firstInvoices.filter(
					(invoice) => invoice?.discount === 0 && invoice.total === 10_000,
				),
			).toHaveLength(40);

			await Promise.all(
				subscriptions.map((subscription) => renew(subscription.id)),
			);
			const renewals = await Promise.all(
				subscriptions.map(async (subscription) =>
					(await invoicesOf(subscription.id)).at(-1),
				),
			);
			expect(
				renewals.filter((invoice) => invoice?.discount === 5_000),
			).toHaveLength(10);
			expect(await redemptionsOf(discount.id)).toBe(10);
		}, 60_000);

		test("20 concurrent subscriptions of one customer respect max_uses_per_customer", async () => {
			const price = await seedPrice(10_000);
			const customer = await seedCustomer();
			const discount = await seedDiscount({ max_uses_per_customer: 2 });

			await Promise.all(
				Array.from({ length: 20 }, () =>
					subscribe(customer.id, price.id, 1, discount.id),
				),
			);

			expect(await redemptionsOf(discount.id)).toBe(2);
		}, 30_000);

		test("a discount stops redeeming at the exact expiry instant and keeps applying to earlier redemptions", async () => {
			const price = await seedPrice(10_000);
			const expiresAtSeconds =
				Math.floor(Date.now() / 1000) + 60 * 24 * 60 * 60;
			const expiresAt = new Date(expiresAtSeconds * 1000);
			const discount = await seedDiscount({
				duration: DiscountDuration.FOREVER,
				expires_at: expiresAtSeconds,
			});
			const [early, onTime] = await Promise.all([
				seedCustomer(),
				seedCustomer(),
			]);

			vi.useFakeTimers({ toFake: ["Date"] });
			vi.setSystemTime(new Date(expiresAt.getTime() - 1));
			const before = await subscribe(early.id, price.id, 1, discount.id);
			vi.setSystemTime(expiresAt);
			const at = await subscribe(onTime.id, price.id, 1, discount.id);
			await renew(before.id);
			vi.useRealTimers();

			expect({
				before: (await invoicesOf(before.id)).map(
					(invoice) => invoice.discount,
				),
				at: (await invoicesOf(at.id)).map((invoice) => invoice.discount),
				redemptions: await redemptionsOf(discount.id),
			}).toEqual({ before: [5_000, 5_000], at: [0], redemptions: 1 });
		}, 30_000);

		test("a REPEATING discount anchored on Jan 31 covers exactly its months", async () => {
			const price = await seedPrice(10_000);
			const customer = await seedCustomer();
			const discount = await seedDiscount({
				duration: DiscountDuration.REPEATING,
				duration_in_months: 3,
			});

			const anchor = new Date("2027-01-31T10:00:00.000Z");
			vi.useFakeTimers({ toFake: ["Date"] });
			vi.setSystemTime(anchor);
			const subscription = await subscribe(
				customer.id,
				price.id,
				1,
				discount.id,
			);
			vi.useRealTimers();
			for (let period = 1; period <= 5; period += 1) {
				await kit.pool.query(
					`update subscriptions set current_period_start = $2, current_period_end = $3 where id = $1`,
					[
						stripPrefix(subscription.id),
						addBillingPeriods(anchor, "MONTH", 1, "UTC", period),
						addBillingPeriods(anchor, "MONTH", 1, "UTC", period + 1),
					],
				);
				await kit.internalAdapter.createRenewalInvoice(subscription.id);
			}

			const { rows } = await kit.pool.query<{
				period_start: Date;
				discount: number;
			}>(
				"select period_start, discount::int from invoices where subscription_id = $1 order by period_start",
				[stripPrefix(subscription.id)],
			);
			expect(
				rows.map((row) => [
					row.period_start.toISOString().slice(0, 10),
					row.discount,
				]),
			).toEqual([
				["2027-01-31", 5_000],
				["2027-02-28", 5_000],
				["2027-03-31", 5_000],
				["2027-04-30", 0],
				["2027-05-31", 0],
				["2027-06-30", 0],
			]);
		}, 30_000);
	},
);

import { ApiError, EndpointError } from "@senly/errors";
import {
	CollectionMethod,
	Currency,
	Price,
	Product,
	SubscriptionStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { updateSubscriptionItem } from "@/core/api/routes/subscription-items/index";
import {
	assignSubscriptionSeat,
	revokeSubscriptionSeat,
} from "@/core/api/routes/subscription-seats/index";
import { stripPrefix } from "@/core/db/utils";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

type DirectEndpoint = (input: Record<string, unknown>) => Promise<unknown>;

type Outcome =
	| { ok: true; body: Record<string, unknown> }
	| { ok: false; code: string; status: number };

const settle = async (operation: () => Promise<unknown>): Promise<Outcome> => {
	try {
		return { ok: true, body: (await operation()) as Record<string, unknown> };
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

describe.skipIf(skip !== null)("subscription seats (real PostgreSQL)", () => {
	let kit: TestDatabase;
	let context: PaymentContext;

	beforeAll(async () => {
		kit = await createTestDatabase();
		context = {
			options: { version: "2026-08-27" },
			version: "2026-08-27",
			appName: "test",
			baseURL: "https://merchant.example.com",
			tunnelURL: "",
			adapter: kit.adapter,
			internalAdapter: kit.internalAdapter,
			runtimeEvents: { emit: <T>(value: T) => value },
			requestId: "subscription-seats-test",
			plugins: [],
			pluginEvents: {},
			logger: {
				debug: () => {},
				info: () => {},
				warn: () => {},
				error: () => {},
			},
		} as unknown as PaymentContext;
	}, 120_000);

	afterAll(async () => {
		await kit?.teardown();
	});

	const invoke = async (
		endpoint: unknown,
		input: {
			method: "POST" | "PUT" | "DELETE";
			body?: Record<string, unknown>;
			params?: Record<string, string>;
		},
	) => {
		const response = (await (endpoint as DirectEndpoint)({
			...input,
			context,
			request: new Request("https://merchant.example.com", {
				method: input.method,
				headers: { "idempotency-key": crypto.randomUUID() },
			}),
			asResponse: true,
		})) as Response;
		return response.json();
	};

	const assign = (itemId: string, externalSeatId: string) =>
		settle(() =>
			invoke(assignSubscriptionSeat(rateLimiters), {
				method: "POST",
				params: { id: itemId },
				body: { external_seat_id: externalSeatId },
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

	let seq = 0;
	const seedItem = async (quantity: number) => {
		seq += 1;
		const product = await kit.internalAdapter.createProduct(
			productCreateRequestSchema.parse({
				name: `Seats ${Date.now()}-${seq}`,
				type: Product.SERVICE,
			}),
		);
		const price = await kit.internalAdapter.createPrice(
			priceCreateSchema.parse({
				product_id: product.id,
				unit_amount: 10_000,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			}),
		);
		const customer = await kit.internalAdapter.createCustomer({
			email: `subscription-seats-${Date.now()}-${seq}@example.com`,
			first_name: "Wanjiru",
			phone_number: `+2547${String(seq).padStart(8, "0")}`,
		});
		const subscription = await kit.internalAdapter.createSubscription({
			customer_id: customer.id,
			items: [{ price_id: price.id, quantity }],
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 7,
			cancel_at_period_end: false,
		});
		await kit.pool.query(`update subscriptions set status = $2 where id = $1`, [
			stripPrefix(subscription.id),
			SubscriptionStatus.ACTIVE,
		]);
		const [item] =
			await kit.internalAdapter.findSubscriptionItemsBySubscription(
				subscription.id,
			);
		if (!item) throw new Error(`subscription ${subscription.id} has no items`);
		return item;
	};

	const storedState = async (itemId: string) => {
		const item = await kit.internalAdapter.findSubscriptionItemById(itemId);
		return {
			quantity: item?.quantity,
			assigned:
				await kit.internalAdapter.countAssignedSubscriptionSeats(itemId),
		};
	};

	test("assigning a seat on an ACTIVE item with room succeeds", async () => {
		const item = await seedItem(5);

		const outcome = await assign(item.id, "user_1");

		expect(outcome).toMatchObject({
			ok: true,
			body: {
				object: "subscription_seat",
				subscription_item_id: item.id,
				external_seat_id: "user_1",
				status: "ASSIGNED",
			},
		});
		expect(await storedState(item.id)).toEqual({ quantity: 5, assigned: 1 });
	});

	test("item quantity cannot be lowered below the assigned seats", async () => {
		const item = await seedItem(3);
		for (const user of ["a", "b", "c"]) {
			expect((await assign(item.id, user)).ok).toBe(true);
		}

		const outcome = await setQuantity(item.id, 1);

		expect(outcome).toEqual({
			ok: false,
			code: "SEAT_QUANTITY_BELOW_ASSIGNED",
			status: 409,
		});
		expect(await storedState(item.id)).toEqual({ quantity: 3, assigned: 3 });
	});

	test("item quantity can be lowered to the assigned seat count", async () => {
		const item = await seedItem(3);
		for (const user of ["a", "b"]) {
			expect((await assign(item.id, user)).ok).toBe(true);
		}

		const outcome = await setQuantity(item.id, 2);

		expect(outcome).toMatchObject({ ok: true, body: { quantity: 2 } });
		expect(await storedState(item.id)).toEqual({ quantity: 2, assigned: 2 });
	});

	test("concurrent assigns never exceed the item quantity", async () => {
		const item = await seedItem(2);

		const outcomes = await Promise.all(
			Array.from({ length: 6 }, (_, index) => assign(item.id, `user_${index}`)),
		);

		expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(2);
		expect(outcomes.filter((outcome) => !outcome.ok)).toEqual(
			Array.from({ length: 4 }, () => ({
				ok: false,
				code: "SEAT_LIMIT_REACHED",
				status: 409,
			})),
		);
		expect(await storedState(item.id)).toEqual({ quantity: 2, assigned: 2 });
	});

	test("concurrent assigns of the same external seat assign it once", async () => {
		const item = await seedItem(5);

		const outcomes = await Promise.all(
			Array.from({ length: 4 }, () => assign(item.id, "same_user")),
		);

		expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1);
		for (const outcome of outcomes.filter((outcome) => !outcome.ok)) {
			expect(outcome).toEqual({
				ok: false,
				code: "SEAT_ALREADY_ASSIGNED",
				status: 409,
			});
		}
		expect(await storedState(item.id)).toEqual({ quantity: 5, assigned: 1 });
	});

	test("concurrent revokes of one seat revoke it once", async () => {
		const item = await seedItem(2);
		const assigned = await assign(item.id, "user_1");
		if (!assigned.ok) throw new Error(`assign failed: ${assigned.code}`);
		const seatId = String(assigned.body.id);

		const outcomes = await Promise.all(
			Array.from({ length: 4 }, () =>
				settle(() =>
					invoke(revokeSubscriptionSeat(rateLimiters), {
						method: "DELETE",
						params: { id: item.id, seatId },
					}),
				),
			),
		);

		expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1);
		for (const outcome of outcomes.filter((outcome) => !outcome.ok)) {
			expect(outcome).toEqual({
				ok: false,
				code: "SEAT_ALREADY_REVOKED",
				status: 409,
			});
		}
		expect(await storedState(item.id)).toEqual({ quantity: 2, assigned: 0 });
		expect((await assign(item.id, "user_1")).ok).toBe(true);
	});

	test("a concurrent quantity decrease and assign never leave more seats than quantity", async () => {
		for (let round = 0; round < 5; round += 1) {
			const item = await seedItem(2);
			expect((await assign(item.id, "first")).ok).toBe(true);

			await Promise.all([setQuantity(item.id, 1), assign(item.id, "second")]);

			const state = await storedState(item.id);
			expect(state.assigned).toBeLessThanOrEqual(state.quantity ?? 0);
		}
	}, 30_000);
});

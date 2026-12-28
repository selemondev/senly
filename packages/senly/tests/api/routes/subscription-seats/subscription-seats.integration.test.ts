import { ApiError, EndpointError } from "@senly/errors";
import {
	BenefitType,
	CollectionMethod,
	Currency,
	Price,
	Product,
	SubscriptionStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import * as z from "zod";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { updateSubscriptionItem } from "@/core/api/routes/subscription-items/index";
import {
	assignSubscriptionSeat,
	revokeSubscriptionSeat,
} from "@/core/api/routes/subscription-seats/index";
import {
	grantBenefitsForPurchase,
	revokeBenefitsForScope,
} from "@/core/benefits/grant-service";
import { stripPrefix } from "@/core/db/utils";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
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

const seatRouteBodySchema = z.object({
	id: z.string().optional(),
	object: z.string().optional(),
	subscription_item_id: z.string().optional(),
	external_seat_id: z.string().optional(),
	customer_id: z.string().nullable().optional(),
	status: z.string().optional(),
	quantity: z.number().optional(),
});

type SeatRouteBody = z.infer<typeof seatRouteBodySchema>;

type SeatRouteInput = {
	method: "POST" | "PUT" | "DELETE";
	body?: {
		external_seat_id?: string;
		customer_id?: string;
		quantity?: number;
	};
	params?: Record<string, string>;
};

type Outcome =
	| { ok: true; body: SeatRouteBody }
	| { ok: false; code: string; status: number };

const settle = async (
	operation: () => Promise<SeatRouteBody>,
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

describe.skipIf(skip !== null)("subscription seats (real PostgreSQL)", () => {
	let kit: TestDatabase;
	let context: PaymentContext;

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
			requestId: "subscription-seats-test",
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

	// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
	const assignEndpoint = assignSubscriptionSeat(rateLimiters) as DirectEndpoint;
	// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
	const revokeEndpoint = revokeSubscriptionSeat(rateLimiters) as DirectEndpoint;
	// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
	const updateItemEndpoint = updateSubscriptionItem(
		rateLimiters,
	) as DirectEndpoint;

	const invoke = async (
		endpoint: DirectEndpoint,
		input: SeatRouteInput,
	): Promise<SeatRouteBody> => {
		const response = await endpoint({
			...input,
			context,
			request: new Request("https://merchant.example.com", {
				method: input.method,
				headers: { "idempotency-key": crypto.randomUUID() },
			}),
			asResponse: true,
		});
		if (!(response instanceof Response)) {
			throw new Error("expected endpoint to return a Response");
		}
		return seatRouteBodySchema.parse(await response.json());
	};

	const assign = (
		itemId: string,
		externalSeatId: string,
		customerId?: string,
	) =>
		settle(() =>
			invoke(assignEndpoint, {
				method: "POST",
				params: { id: itemId },
				body: { external_seat_id: externalSeatId, customer_id: customerId },
			}),
		);

	const revoke = (itemId: string, seatId: string) =>
		settle(() =>
			invoke(revokeEndpoint, {
				method: "DELETE",
				params: { id: itemId, seatId },
			}),
		);

	const setQuantity = (itemId: string, quantity: number) =>
		settle(() =>
			invoke(updateItemEndpoint, {
				method: "PUT",
				params: { id: itemId },
				body: { quantity },
			}),
		);

	let seq = 0;
	const seedCustomer = async () => {
		seq += 1;
		return kit.internalAdapter.createCustomer({
			email: `subscription-seats-${Date.now()}-${seq}@example.com`,
			first_name: "Wanjiru",
			phone_number: `+2547${String(seq).padStart(8, "0")}`,
		});
	};

	const seedBenefit = async () => {
		seq += 1;
		return kit.internalAdapter.createBenefit({
			type: BenefitType.FEATURE_FLAG,
			name: `Seat flag ${seq}`,
			slug: `seat-flag-${Date.now()}-${seq}`,
			properties: { flag: `seat-flag-${seq}` },
		});
	};

	const seedItem = async (quantity: number, benefitIds: string[] = []) => {
		seq += 1;
		const product = await kit.internalAdapter.createProduct(
			productCreateRequestSchema.parse({
				name: `Seats ${Date.now()}-${seq}`,
				type: Product.SERVICE,
			}),
		);
		for (const benefitId of benefitIds) {
			await kit.internalAdapter.attachProductBenefit(product.id, benefitId);
		}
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
		const customer = await seedCustomer();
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

	const setStatus = (subscriptionId: string, status: string) =>
		kit.pool.query(`update subscriptions set status = $2 where id = $1`, [
			stripPrefix(subscriptionId),
			status,
		]);

	const seatGrants = async (customerId: string) =>
		(
			await kit.pool.query<{
				benefit_id: string;
				subscription_seat_id: string | null;
				status: string;
			}>(
				`select benefit_id, subscription_seat_id, status from benefit_grants where customer_id = $1 order by benefit_id`,
				[stripPrefix(customerId)],
			)
		).rows.map((row) => ({
			benefit: row.benefit_id,
			seat: row.subscription_seat_id,
			status: row.status,
		}));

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

	test("replacing subscription items counts every assigned seat past 100 and skips revoked seats", async () => {
		const item = await seedItem(102);
		await kit.pool.query(
			`insert into subscription_seats (id, subscription_item_id, external_seat_id)
			 select gen_random_uuid(), $1, 'member-' || n from generate_series(1, 102) n`,
			[stripPrefix(item.id)],
		);
		await kit.pool.query(
			`update subscription_seats set status = 'REVOKED', revoked_at = now()
			 where subscription_item_id = $1 and external_seat_id = 'member-1'`,
			[stripPrefix(item.id)],
		);
		const replace = (quantity: number) =>
			kit.internalAdapter.updateSubscription(item.subscription_id, {
				items: [{ price_id: item.price_id, quantity }],
			});
		await expect(replace(100)).rejects.toMatchObject({
			errorCode: "SEAT_QUANTITY_BELOW_ASSIGNED",
		});
		expect(await storedState(item.id)).toEqual({
			quantity: 102,
			assigned: 101,
		});
		await replace(101);
		expect(await storedState(item.id)).toEqual({
			quantity: 101,
			assigned: 101,
		});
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
					invoke(revokeEndpoint, {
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

	test("a seat holder gets and loses their own grant of the item's benefits", async () => {
		const benefit = await seedBenefit();
		const item = await seedItem(2, [benefit.id]);
		const member = await seedCustomer();

		const assigned = await assign(item.id, "member", member.id);
		if (!assigned.ok) throw new Error(`assign failed: ${assigned.code}`);
		const seatId = stripPrefix(String(assigned.body.id));

		expect(assigned.body.customer_id).toBe(member.id);
		expect(await seatGrants(member.id)).toEqual([
			{ benefit: stripPrefix(benefit.id), seat: seatId, status: "GRANTED" },
		]);

		expect((await revoke(item.id, String(assigned.body.id))).ok).toBe(true);

		expect(await seatGrants(member.id)).toEqual([
			{ benefit: stripPrefix(benefit.id), seat: seatId, status: "REVOKED" },
		]);
	});

	test("a customer holds at most one seat on an item", async () => {
		const item = await seedItem(3);
		const member = await seedCustomer();
		expect((await assign(item.id, "first", member.id)).ok).toBe(true);

		const outcome = await assign(item.id, "second", member.id);

		expect(outcome).toEqual({
			ok: false,
			code: "SEAT_CUSTOMER_ALREADY_ASSIGNED",
			status: 409,
		});
		expect(await storedState(item.id)).toEqual({ quantity: 3, assigned: 1 });
	});

	test("a seat for an unknown customer is refused", async () => {
		const item = await seedItem(1);

		const outcome = await assign(
			item.id,
			"ghost",
			"cus_0190f4d6-1c2b-7d4e-8f5a-6b7c8d9e0f1a",
		);

		expect(outcome).toEqual({
			ok: false,
			code: "CUSTOMER_NOT_FOUND",
			status: 404,
		});
		expect(await storedState(item.id)).toEqual({ quantity: 1, assigned: 0 });
	});

	test("seat grants end with the subscription's access and return with it", async () => {
		const benefit = await seedBenefit();
		const item = await seedItem(1, [benefit.id]);
		const member = await seedCustomer();
		const assigned = await assign(item.id, "member", member.id);
		if (!assigned.ok) throw new Error(`assign failed: ${assigned.code}`);
		const seatId = stripPrefix(String(assigned.body.id));
		const subscription = await kit.internalAdapter.findSubscriptionById(
			item.subscription_id,
		);
		if (!subscription) throw new Error("subscription missing");

		await setStatus(subscription.id, SubscriptionStatus.CANCELED);
		await revokeBenefitsForScope(context, {
			customerId: subscription.customer_id,
			subscriptionId: subscription.id,
		});
		expect(await seatGrants(member.id)).toEqual([
			{ benefit: stripPrefix(benefit.id), seat: seatId, status: "REVOKED" },
		]);

		await setStatus(subscription.id, SubscriptionStatus.ACTIVE);
		await grantBenefitsForPurchase(context, {
			customerId: subscription.customer_id,
			subscriptionId: subscription.id,
			productIds: [],
		});
		expect(await seatGrants(member.id)).toEqual([
			{ benefit: stripPrefix(benefit.id), seat: seatId, status: "GRANTED" },
		]);
	});
});

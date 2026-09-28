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
import { cancelSubscription } from "@/core/api/routes/subscriptions/index";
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

const DAY_MS = 24 * 60 * 60 * 1000;

type DirectEndpoint = (input: Record<string, unknown>) => Promise<unknown>;

type SubscriptionRow = {
	status: string;
	cancel_at_period_end: boolean;
	canceled_at: Date | null;
	cancel_at: Date | null;
	ended_at: Date | null;
	payment_method_id: string | null;
};

const expectApiError = async (operation: () => Promise<unknown>) => {
	try {
		await operation();
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		expect(cause).toBeInstanceOf(ApiError);
		return cause as ApiError;
	}
	throw new Error("Expected ApiError");
};

describe.skipIf(skip !== null)("subscription actions (real PostgreSQL)", () => {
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
			requestId: "subscription-actions-test",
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

	const invoke = async <T>(
		endpoint: unknown,
		input: {
			method: "POST" | "PUT";
			body?: Record<string, unknown>;
			params?: Record<string, string>;
		},
		ctx: PaymentContext = context,
	): Promise<T> => {
		// Better Call's concrete endpoint type is erased by the endpoint tree;
		// direct calls restore only its call shape.
		const response = (await (endpoint as DirectEndpoint)({
			...input,
			context: ctx,
			request: new Request("https://merchant.example.com", {
				method: input.method,
			}),
			asResponse: true,
		})) as Response;
		return (await response.json()) as T;
	};

	const cancel = <T>(id: string, body: Record<string, unknown>) =>
		invoke<T>(cancelSubscription(rateLimiters), {
			method: "POST",
			params: { id },
			body,
		});

	let seq = 0;
	const seedSubscription = async (
		options: { trialDays?: number; unitAmount?: number } = {},
	) => {
		seq += 1;
		const customer = await kit.internalAdapter.createCustomer({
			email: `subscription-${Date.now()}-${seq}@example.com`,
			first_name: "Achieng",
			phone_number: `+2547${String(seq).padStart(8, "0")}`,
		});
		const product = await kit.internalAdapter.createProduct(
			productCreateRequestSchema.parse({
				name: `Plan ${Date.now()}-${seq}`,
				type: Product.SERVICE,
			}),
		);
		const price = await kit.internalAdapter.createPrice(
			priceCreateSchema.parse({
				product_id: product.id,
				unit_amount: options.unitAmount ?? 30_000,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			}),
		);
		return kit.internalAdapter.createSubscription({
			customer_id: customer.id,
			items: [{ price_id: price.id, quantity: 1 }],
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 7,
			cancel_at_period_end: false,
			...(options.trialDays ? { trial_period_days: options.trialDays } : {}),
		});
	};

	const setRow = async (id: string, fields: Record<string, unknown>) => {
		const entries = Object.entries(fields);
		const assignments = entries
			.map(([column], index) => `"${column}" = $${index + 2}`)
			.join(", ");
		await kit.pool.query(
			`update subscriptions set ${assignments} where id = $1`,
			[stripPrefix(id), ...entries.map(([, value]) => value)],
		);
	};

	const rowOf = async (id: string) => {
		const { rows } = await kit.pool.query<SubscriptionRow>(
			"select status, cancel_at_period_end, canceled_at, cancel_at, ended_at, payment_method_id from subscriptions where id = $1",
			[stripPrefix(id)],
		);
		const row = rows[0];
		if (!row) throw new Error(`subscription ${id} is gone`);
		return row;
	};

	const canceledEventCount = async (id: string) => {
		const { rows } = await kit.pool.query(
			"select 1 from events where type = 'subscription.canceled' and object_id = $1",
			[stripPrefix(id)],
		);
		return rows.length;
	};

	describe("period-end cancel", () => {
		test("refuses a status that no job would ever end", async () => {
			const subscription = await seedSubscription();
			await setRow(subscription.id, { status: SubscriptionStatus.PAST_DUE });
			const before = await rowOf(subscription.id);

			const error = await expectApiError(() =>
				cancel(subscription.id, { cancel_at_period_end: true }),
			);

			expect(error.errorCode).toBe("INVALID_STATUS_TRANSITION");
			expect(Number(error.statusCode)).toBe(400);
			expect(await rowOf(subscription.id)).toEqual(before);
			expect(await canceledEventCount(subscription.id)).toBe(0);
		});

		test("the adapter write misses a row that stopped being active", async () => {
			const subscription = await seedSubscription();
			const canceledAt = new Date(Date.now() - DAY_MS);
			await setRow(subscription.id, {
				status: SubscriptionStatus.CANCELED,
				canceled_at: canceledAt,
				ended_at: canceledAt,
			});

			for (const data of [
				{ cancel_at_period_end: true, prorate: false },
				{
					cancel_at_period_end: false,
					prorate: false,
					cancel_at: Math.floor((Date.now() + DAY_MS) / 1000),
				},
			]) {
				expect(
					await kit.internalAdapter.cancelSubscription(subscription.id, data),
				).toBeNull();
			}

			const row = await rowOf(subscription.id);
			expect(row).toMatchObject({
				status: SubscriptionStatus.CANCELED,
				cancel_at_period_end: false,
				cancel_at: null,
			});
			expect(row.canceled_at?.getTime()).toBe(canceledAt.getTime());
		});

		test("a lost race answers 409 without a second canceled event", async () => {
			const subscription = await seedSubscription();
			const canceledAt = new Date(Date.now() - DAY_MS);
			await setRow(subscription.id, {
				status: SubscriptionStatus.CANCELED,
				canceled_at: canceledAt,
				ended_at: canceledAt,
			});
			const staleRead = {
				...context,
				internalAdapter: {
					...kit.internalAdapter,
					findSubscriptionById: async () => ({
						...subscription,
						status: SubscriptionStatus.ACTIVE,
					}),
				},
			} as unknown as PaymentContext;

			const error = await expectApiError(() =>
				invoke(
					cancelSubscription(rateLimiters),
					{
						method: "POST",
						params: { id: subscription.id },
						body: { cancel_at_period_end: true },
					},
					staleRead,
				),
			);

			expect(error.errorCode).toBe("INVALID_STATUS_TRANSITION");
			expect(Number(error.statusCode)).toBe(409);
			expect(await canceledEventCount(subscription.id)).toBe(0);
			expect((await rowOf(subscription.id)).canceled_at?.getTime()).toBe(
				canceledAt.getTime(),
			);
		});
	});
});

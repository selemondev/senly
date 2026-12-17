import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import {
	CollectionMethod,
	Currency,
	Model,
	Price,
	Product,
	SubscriptionStatus,
	UsageAggregation,
} from "@senly/shared";
import { uuidv7 } from "uuidv7";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createUsageRecord } from "@/core/api/routes/usage-records/index";
import type { JsonRecordValue } from "@/core/db/adapters/internal/adapter-types";
import { stripPrefix } from "@/core/db/utils";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type {
	PaymentContext,
	PaymentRequestContext,
} from "@/core/types/context";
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

type UsageRecordPayload = Record<string, JsonRecordValue>;

describe.skipIf(skip !== null)("POST /usage_records (real PostgreSQL)", () => {
	let kit: TestDatabase;
	let context: PaymentContext;
	let seq = 0;

	beforeAll(async () => {
		kit = await createTestDatabase();
		context = partialFake<PaymentRequestContext>({
			options: partialFake<PaymentContext["options"]>({
				version: "2026-11-26",
			}),
			version: "2026-11-26",
			appName: "test",
			baseURL: "https://merchant.example.com",
			tunnelURL: "",
			adapter: kit.adapter,
			internalAdapter: kit.internalAdapter,
			runtimeEvents: { emit: <T>(value: T) => value },
			requestId: "usage-records-test",
			plugins: [],
			pluginEvents: {},
			logger: partialFake<PaymentContext["logger"]>({
				info: () => {},
				warn: () => {},
				error: () => {},
			}),
		});
	}, 120_000);

	afterAll(async () => {
		await kit?.teardown();
	});

	beforeEach(async () => {
		await kit.reset();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	const report = async (body: UsageRecordPayload) => {
		try {
			// SAFETY: direct-call test invocation of the usage record creation endpoint.
			const endpoint = createUsageRecord(rateLimiters) as DirectEndpoint;
			const response = await endpoint({ body, context, asResponse: true });
			if (!(response instanceof Response)) {
				throw new Error("Expected Response");
			}
			return { status: response.status, body: await response.json() };
		} catch (error) {
			const cause = error instanceof EndpointError ? error.cause : error;
			if (!(cause instanceof ApiError)) throw error;
			return {
				status: cause.statusCode,
				body: { error: { code: cause.errorCode } },
			};
		}
	};

	const seedUsageSubscription = async (status: SubscriptionStatus) => {
		seq += 1;
		const product = await kit.internalAdapter.createProduct(
			productCreateRequestSchema.parse({
				name: `Plan ${seq}`,
				type: Product.SERVICE,
			}),
		);
		const price = await kit.internalAdapter.createPrice(
			priceCreateSchema.parse({
				product_id: product.id,
				currency: Currency.KES,
				type: Price.RECURRING,
				pricing_model: Model.TIERED,
				usage_aggregation: UsageAggregation.SUM,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			}),
		);
		await kit.internalAdapter.createPriceTiers(price.id, [
			{ up_to: 10, unit_amount: 100, flat_amount: 0 },
			{ up_to: null, unit_amount: 50, flat_amount: 0 },
		]);
		const customer = await kit.internalAdapter.createCustomer({
			email: `usage-records-${seq}@example.com`,
			first_name: "Akinyi",
			phone_number: `+2547${String(seq).padStart(8, "0")}`,
			external_id: `user_${randomUUID()}`,
		});
		const subscription = await kit.internalAdapter.createSubscription({
			customer_id: customer.id,
			items: [{ price_id: price.id, quantity: 1 }],
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 7,
			cancel_at_period_end: false,
		});
		await kit.pool.query(
			"update subscriptions set status = $2, current_period_start = current_period_start - interval '1 day' where id = $1",
			[stripPrefix(subscription.id), status],
		);
		return { subscription, itemId: subscription.items[0]!.id };
	};

	const storedQuantities = async (itemId: string) => {
		const { rows } = await kit.pool.query<{ quantity: number }>(
			"select quantity from usage_records where subscription_item_id = $1 order by created_at",
			[stripPrefix(itemId)],
		);
		return rows.map((row) => row.quantity);
	};

	test("usage reported while the subscription is PAST_DUE is recorded", async () => {
		const { itemId } = await seedUsageSubscription(SubscriptionStatus.PAST_DUE);

		const reported = await report({
			subscription_item_id: itemId,
			quantity: 5,
			idempotency_key: uuidv7(),
		});

		expect(reported.status, JSON.stringify(reported.body)).toBe(201);
		expect(await storedQuantities(itemId)).toEqual([5]);
	});

	test("a recorded_at_lte of 0 lists no records and a recorded_at_gte of 0 lists them all", async () => {
		const { subscription, itemId } = await seedUsageSubscription(
			SubscriptionStatus.ACTIVE,
		);
		const reported = await report({
			subscription_item_id: itemId,
			quantity: 5,
			idempotency_key: uuidv7(),
		});
		expect(reported.status, JSON.stringify(reported.body)).toBe(201);

		const upToZero = await kit.internalAdapter.listUsageRecords(
			10,
			undefined,
			undefined,
			{ subscription_id: subscription.id, recorded_at_lte: 0 },
		);
		const fromZero = await kit.internalAdapter.listUsageRecords(
			10,
			undefined,
			undefined,
			{ subscription_id: subscription.id, recorded_at_gte: 0 },
		);

		expect(upToZero.data).toHaveLength(0);
		expect(fromZero.data).toHaveLength(1);
	});

	test("a recorded_at of 0 is refused as before the first billing period and stores nothing", async () => {
		const { itemId } = await seedUsageSubscription(SubscriptionStatus.ACTIVE);

		let refused: unknown;
		try {
			await kit.internalAdapter.createUsageRecord({
				subscription_item_id: itemId,
				quantity: 5,
				recorded_at: 0,
				idempotency_key: uuidv7(),
			});
		} catch (error) {
			refused = error;
		}

		expect(refused).toBeInstanceOf(ApiError);
		expect(refused).toMatchObject({
			errorCode: "RECORDED_AT_IN_INVOICED_PERIOD",
			statusCode: 400,
			message: expect.stringContaining("falls before the first billing period"),
		});
		expect(await storedQuantities(itemId)).toEqual([]);
	});

	test.for([
		SubscriptionStatus.CANCELED,
		SubscriptionStatus.UNPAID,
		SubscriptionStatus.PAUSED,
	])(
		"usage reported while the subscription is %s is refused",
		async (status) => {
			const { itemId } = await seedUsageSubscription(status);

			const reported = await report({
				subscription_item_id: itemId,
				quantity: 5,
				idempotency_key: uuidv7(),
			});

			expect(reported).toEqual({
				status: 409,
				body: { error: { code: "SUBSCRIPTION_NOT_ACTIVE" } },
			});
			expect(await storedQuantities(itemId)).toEqual([]);
		},
	);

	test.for([
		{ periodStart: "2030-01-01T00:00:00.400Z", status: 201, stored: [5] },
		{ periodStart: "2030-01-01T00:00:00.500Z", status: 201, stored: [5] },
		{ periodStart: "2030-01-01T00:00:00.501Z", status: 400, stored: [] },
	])(
		"usage reported without recorded_at at 00:00:00.500 into a period starting at $periodStart answers $status",
		async ({ periodStart, status, stored }) => {
			const { subscription, itemId } = await seedUsageSubscription(
				SubscriptionStatus.ACTIVE,
			);
			await kit.pool.query(
				"update subscriptions set current_period_start = $2, current_period_end = $3 where id = $1",
				[
					stripPrefix(subscription.id),
					new Date(periodStart),
					new Date("2030-02-01T00:00:00.400Z"),
				],
			);
			vi.useFakeTimers({ toFake: ["Date"] });
			vi.setSystemTime(new Date("2030-01-01T00:00:00.500Z"));

			const reported = await report({
				subscription_item_id: itemId,
				quantity: 5,
				idempotency_key: uuidv7(),
			});

			expect(reported.status, JSON.stringify(reported.body)).toBe(status);
			expect(await storedQuantities(itemId)).toEqual(stored);
		},
	);

	test("a replayed key with the same body answers 201 with the stored record", async () => {
		const { itemId } = await seedUsageSubscription(SubscriptionStatus.ACTIVE);
		const body = {
			subscription_item_id: itemId,
			quantity: 5,
			idempotency_key: uuidv7(),
			metadata: { region: "nairobi", units: 5 },
		};

		const original = await report(body);
		const replay = await report({
			...body,
			metadata: { units: 5, region: "nairobi" },
		});

		expect(original.status).toBe(201);
		expect(replay).toEqual({ status: 201, body: original.body });
		expect(await storedQuantities(itemId)).toEqual([5]);
	});

	test.for([
		{ change: "quantity", patch: { quantity: 500 } },
		{ change: "recorded_at", patch: { recorded_at: 1 } },
		{ change: "metadata", patch: { metadata: { region: "mombasa" } } },
		{ change: "subscription_item_id", patch: null },
	])(
		"a replayed key with a different $change answers 422 IDEMPOTENCY_KEY_REUSE",
		async ({ patch }) => {
			const first = await seedUsageSubscription(SubscriptionStatus.ACTIVE);
			const second = await seedUsageSubscription(SubscriptionStatus.ACTIVE);
			const body = {
				subscription_item_id: first.itemId,
				quantity: 5,
				idempotency_key: uuidv7(),
				metadata: { region: "nairobi" },
			};

			const original = await report(body);
			const replay = await report({
				...body,
				...(patch ?? { subscription_item_id: second.itemId }),
			});

			expect(original.status).toBe(201);
			expect(replay).toEqual({
				status: 422,
				body: { error: { code: "IDEMPOTENCY_KEY_REUSE" } },
			});
			expect(await storedQuantities(first.itemId)).toEqual([5]);
			expect(await storedQuantities(second.itemId)).toEqual([]);
		},
	);

	test("twelve concurrent reports with one key store one record and refuse the other body", async () => {
		const { itemId } = await seedUsageSubscription(SubscriptionStatus.ACTIVE);
		const key = uuidv7();
		const quantities = Array.from({ length: 12 }, (_, index) =>
			index % 2 === 0 ? 5 : 7,
		);

		const outcomes = await Promise.allSettled(
			quantities.map((quantity) =>
				report({
					subscription_item_id: itemId,
					quantity,
					idempotency_key: key,
				}),
			),
		);
		const stored = await storedQuantities(itemId);
		const answers = outcomes.map((outcome, index) => {
			if (outcome.status === "rejected") throw outcome.reason;
			return { quantity: quantities[index], status: outcome.value.status };
		});

		const statusesFor = (matches: boolean) =>
			answers
				.filter((answer) => (answer.quantity === stored[0]) === matches)
				.map((answer) => answer.status)
				.sort();

		expect(stored).toHaveLength(1);
		expect(statusesFor(true)).toEqual([201, 201, 201, 201, 201, 201]);
		expect(statusesFor(false)).toEqual([422, 422, 422, 422, 422, 422]);
	});
});

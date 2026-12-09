import {
	BenefitType,
	CollectionMethod,
	Currency,
	EventsEnum,
	Price,
	Product,
	SubscriptionStatus,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import {
	deleteEntitlementOverride,
	listEntitlementOverrides,
	setEntitlementOverride,
} from "@/core/api/routes/subscriptions/entitlement-overrides";
import { buildCustomerState } from "@/core/benefits/customer-state";
import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import { stripPrefix } from "@/core/db/utils";
import { createRateLimiters } from "@/core/redis/rate-limit";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const rateLimiters = createRateLimiters({ rateLimit: { enabled: false } });

type OverrideBody = {
	id: string;
	object: string;
	subscription_id: string;
	customer_id: string;
	key: string;
	limit: number;
	deleted?: boolean;
	data?: OverrideBody[];
};

describe.skipIf(skip !== null)(
	"limit merging and entitlement overrides (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;
		let seq = 0;

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = partialFake<PaymentContext & { requestId: string }>({
				options: { version: DEFAULT_VERSION },
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "entitlement-overrides-test",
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

		beforeEach(async () => {
			await kit.reset();
		}, 60_000);

		const invoke = async (
			endpoint: DirectEndpoint,
			input: {
				method: "GET" | "PUT" | "DELETE";
				params: Record<string, string>;
				body?: { key: string; limit: number };
			},
		) => {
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
				throw new Error("expected Response");
			}
			// SAFETY: entitlement override endpoints return OverrideBody JSON payloads.
			const body = (await response.json()) as OverrideBody;
			return { status: response.status, body };
		};

		const setOverride = (
			subscriptionId: string,
			key: string,
			limit: number,
		) => {
			// SAFETY: better-call endpoints accept DirectEndpointInput when invoked directly with asResponse: true.
			const endpoint = setEntitlementOverride(rateLimiters) as DirectEndpoint;
			return invoke(endpoint, {
				method: "PUT",
				params: { id: subscriptionId },
				body: { key, limit },
			});
		};

		const deleteOverride = (subscriptionId: string, key: string) => {
			// SAFETY: better-call endpoints accept DirectEndpointInput when invoked directly with asResponse: true.
			const endpoint = deleteEntitlementOverride(
				rateLimiters,
			) as DirectEndpoint;
			return invoke(endpoint, {
				method: "DELETE",
				params: { id: subscriptionId, key },
			});
		};

		const listOverrides = (subscriptionId: string) => {
			// SAFETY: better-call endpoints accept DirectEndpointInput when invoked directly with asResponse: true.
			const endpoint = listEntitlementOverrides(rateLimiters) as DirectEndpoint;
			return invoke(endpoint, {
				method: "GET",
				params: { id: subscriptionId },
			});
		};

		const seedCustomer = () => {
			seq += 1;
			return kit.internalAdapter.createCustomer({
				email: `limits-${Date.now()}-${seq}@example.com`,
				first_name: "Mwikali",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
		};

		const seedLimitSubscription = async (
			customerId: string,
			limits: Array<{ key: string; limit: number }>,
			status: SubscriptionStatus = SubscriptionStatus.ACTIVE,
		) => {
			seq += 1;
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Limit plan ${Date.now()}-${seq}`,
					type: Product.SERVICE,
				}),
			);
			const benefitIds: string[] = [];
			for (const [index, entry] of limits.entries()) {
				const benefit = await kit.internalAdapter.createBenefit({
					type: BenefitType.LIMIT,
					name: `Limit ${seq}-${index}`,
					slug: `limit-${Date.now()}-${seq}-${index}`,
					properties: { key: entry.key, limit: entry.limit },
				});
				await kit.internalAdapter.attachProductBenefit(product.id, benefit.id);
				benefitIds.push(benefit.id);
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
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: customerId,
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
			await kit.pool.query(
				"update subscriptions set status = $2 where id = $1",
				[stripPrefix(subscription.id), SubscriptionStatus.ACTIVE],
			);
			await grantBenefitsForPurchase(context, {
				customerId,
				benefitIds,
				subscriptionId: subscription.id,
			});
			if (status !== SubscriptionStatus.ACTIVE) {
				await kit.pool.query(
					"update subscriptions set status = $2 where id = $1",
					[stripPrefix(subscription.id), status],
				);
			}
			return { subscription, benefitIds };
		};

		const limitsOf = async (customerId: string) => {
			const state = await buildCustomerState(kit.internalAdapter, customerId);
			if (!state) throw new Error("state was null");
			return state.limits;
		};

		const eventCount = async (type: string, objectId?: string) => {
			const { rows } = objectId
				? await kit.pool.query<{ count: string }>(
						"select count(*)::text as count from events where type = $1 and object_id = $2",
						[type, stripPrefix(objectId)],
					)
				: await kit.pool.query<{ count: string }>(
						"select count(*)::text as count from events where type = $1",
						[type],
					);
			return Number(rows[0]?.count);
		};

		test("an override replaces its own subscription's grants even when it is lower", async () => {
			const customer = await seedCustomer();
			const { subscription, benefitIds } = await seedLimitSubscription(
				customer.id,
				[{ key: "seats", limit: 10 }],
			);
			expect(await limitsOf(customer.id)).toMatchObject([
				{
					key: "seats",
					limit: 10,
					source: { kind: "benefit", benefit_id: benefitIds[0] },
				},
			]);

			const created = await setOverride(subscription.id, "seats", 3);

			expect(await limitsOf(customer.id)).toMatchObject([
				{
					key: "seats",
					limit: 3,
					source: {
						kind: "override",
						subscription_id: subscription.id,
						override_id: created.body.id,
					},
				},
			]);
		});

		test("the highest value across subscriptions wins", async () => {
			const customer = await seedCustomer();
			const first = await seedLimitSubscription(customer.id, [
				{ key: "seats", limit: 10 },
			]);
			const second = await seedLimitSubscription(customer.id, [
				{ key: "seats", limit: 5 },
			]);

			expect(await limitsOf(customer.id)).toMatchObject([
				{ key: "seats", limit: 10, source: { kind: "benefit" } },
			]);

			const lowered = await setOverride(first.subscription.id, "seats", 3);
			expect(await limitsOf(customer.id)).toMatchObject([
				{
					key: "seats",
					limit: 5,
					source: { kind: "benefit", benefit_id: second.benefitIds[0] },
				},
			]);

			const raised = await setOverride(second.subscription.id, "seats", 40);
			expect(await limitsOf(customer.id)).toMatchObject([
				{
					key: "seats",
					limit: 40,
					source: {
						kind: "override",
						subscription_id: second.subscription.id,
						override_id: raised.body.id,
					},
				},
			]);

			await deleteOverride(second.subscription.id, "seats");
			expect(await limitsOf(customer.id)).toMatchObject([
				{
					key: "seats",
					limit: 5,
					source: { kind: "benefit", benefit_id: second.benefitIds[0] },
				},
			]);

			await deleteOverride(first.subscription.id, "seats");
			expect(await limitsOf(customer.id)).toMatchObject([
				{
					key: "seats",
					limit: 10,
					source: { kind: "benefit", benefit_id: first.benefitIds[0] },
				},
			]);
			expect(lowered.status).toBe(201);
		});

		test("an override on one key leaves the same subscription's other keys alone", async () => {
			const customer = await seedCustomer();
			const { subscription } = await seedLimitSubscription(customer.id, [
				{ key: "seats", limit: 10 },
				{ key: "projects", limit: 4 },
			]);

			await setOverride(subscription.id, "seats", 2);

			expect(
				(await limitsOf(customer.id)).map(({ key, limit }) => ({ key, limit })),
			).toEqual([
				{ key: "projects", limit: 4 },
				{ key: "seats", limit: 2 },
			]);
		});

		test("setting, replacing and deleting answer 201, 200 and 200 with the three override events", async () => {
			const customer = await seedCustomer();
			const { subscription } = await seedLimitSubscription(customer.id, [
				{ key: "seats", limit: 10 },
			]);
			const stateEvents = () => eventCount(EventsEnum.CUSTOMER_STATE_CHANGED);

			let before = await stateEvents();
			const created = await setOverride(subscription.id, "seats", 3);
			expect(created.status).toBe(201);
			expect(created.body).toMatchObject({
				object: "entitlement_override",
				subscription_id: subscription.id,
				customer_id: customer.id,
				key: "seats",
				limit: 3,
			});
			expect(await stateEvents()).toBe(before + 1);
			expect(
				await eventCount(
					EventsEnum.ENTITLEMENT_OVERRIDE_CREATED,
					created.body.id,
				),
			).toBe(1);

			before = await stateEvents();
			const replaced = await setOverride(subscription.id, "seats", 7);
			expect(replaced.status).toBe(200);
			expect(replaced.body).toMatchObject({ id: created.body.id, limit: 7 });
			expect(await stateEvents()).toBe(before + 1);
			expect(
				await eventCount(
					EventsEnum.ENTITLEMENT_OVERRIDE_UPDATED,
					created.body.id,
				),
			).toBe(1);
			const { rows } = await kit.pool.query<{
				data: { previous_attributes: { limit: number } };
			}>("select data from events where type = $1", [
				EventsEnum.ENTITLEMENT_OVERRIDE_UPDATED,
			]);
			expect(rows[0]?.data.previous_attributes).toEqual({ limit: 3 });

			const listed = await listOverrides(subscription.id);
			expect(listed.status).toBe(200);
			expect(listed.body.data).toHaveLength(1);
			expect(listed.body.data?.[0]).toMatchObject({ key: "seats", limit: 7 });

			before = await stateEvents();
			const deleted = await deleteOverride(subscription.id, "seats");
			expect(deleted.status).toBe(200);
			expect(deleted.body).toEqual({
				id: created.body.id,
				object: "entitlement_override",
				deleted: true,
			});
			expect(await stateEvents()).toBe(before + 1);
			expect(
				await eventCount(
					EventsEnum.ENTITLEMENT_OVERRIDE_DELETED,
					created.body.id,
				),
			).toBe(1);
			expect((await listOverrides(subscription.id)).body.data).toEqual([]);
		});

		test("deleting a key with no override answers 404 and sends no event", async () => {
			const customer = await seedCustomer();
			const { subscription } = await seedLimitSubscription(customer.id, [
				{ key: "seats", limit: 10 },
			]);
			const before = await eventCount(EventsEnum.CUSTOMER_STATE_CHANGED);

			await expect(
				deleteOverride(subscription.id, "seats"),
			).rejects.toMatchObject({
				cause: {
					errorCode: "ENTITLEMENT_OVERRIDE_NOT_FOUND",
					statusCode: 404,
				},
			});

			expect(await eventCount(EventsEnum.CUSTOMER_STATE_CHANGED)).toBe(before);
			expect(await eventCount(EventsEnum.ENTITLEMENT_OVERRIDE_DELETED)).toBe(0);
		});

		test("an override on a CANCELED subscription is refused and stores nothing", async () => {
			const customer = await seedCustomer();
			const { subscription } = await seedLimitSubscription(
				customer.id,
				[{ key: "seats", limit: 10 }],
				SubscriptionStatus.CANCELED,
			);
			const before = await eventCount(EventsEnum.CUSTOMER_STATE_CHANGED);

			await expect(
				setOverride(subscription.id, "seats", 3),
			).rejects.toMatchObject({
				cause: {
					errorCode: "ENTITLEMENT_OVERRIDE_SUBSCRIPTION_NOT_LIVE",
					statusCode: 409,
				},
			});

			expect((await listOverrides(subscription.id)).body.data).toEqual([]);
			expect(await eventCount(EventsEnum.ENTITLEMENT_OVERRIDE_CREATED)).toBe(0);
			expect(await eventCount(EventsEnum.CUSTOMER_STATE_CHANGED)).toBe(before);
		});

		test("an override stops counting once its subscription is canceled", async () => {
			const customer = await seedCustomer();
			const first = await seedLimitSubscription(customer.id, [
				{ key: "seats", limit: 10 },
			]);
			const second = await seedLimitSubscription(customer.id, [
				{ key: "seats", limit: 5 },
			]);
			await setOverride(second.subscription.id, "seats", 40);
			expect(await limitsOf(customer.id)).toMatchObject([{ limit: 40 }]);

			await kit.pool.query(
				"update subscriptions set status = $2 where id = $1",
				[stripPrefix(second.subscription.id), SubscriptionStatus.CANCELED],
			);

			expect(await limitsOf(customer.id)).toMatchObject([
				{
					key: "seats",
					limit: 10,
					source: { kind: "benefit", benefit_id: first.benefitIds[0] },
				},
			]);
		});
	},
);

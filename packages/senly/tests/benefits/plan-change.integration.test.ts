import {
	BenefitGrantStatus,
	BenefitType,
	CollectionMethod,
	Currency,
	EventsEnum,
	LicenseKeyStatus,
	Price,
	Product,
	SubscriptionStatus,
	UsageAggregation,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	createSubscriptionItem,
	deleteSubscriptionItem,
	updateSubscriptionItem,
} from "@/core/api/routes/subscription-items/index";
import { updateSubscription } from "@/core/api/routes/subscriptions/index";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import {
	grantBenefitsForPurchase,
	revokeBenefitsForScope,
} from "@/core/benefits/grant-service";
import { deliverBenefitWork } from "@/core/benefits/recovery";
import { stripPrefix } from "@/core/db/utils";
import { createRuntimeEvents } from "@/core/runtime/events";
import {
	type BenefitResponse,
	meterCreateSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import { runSubscriptionRestoredEffects } from "@/core/subscriptions/dunning";
import type {
	PaymentContext,
	PaymentRequestContext,
} from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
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

type PlanEndpoint =
	| ReturnType<typeof updateSubscription>
	| ReturnType<typeof createSubscriptionItem>
	| ReturnType<typeof updateSubscriptionItem>
	| ReturnType<typeof deleteSubscriptionItem>;

interface PlanRequestBody {
	items?: Array<{ price_id: string; quantity: number }>;
	proration_behavior?: string;
	quantity?: number;
	subscription_id?: string;
	price_id?: string;
}

interface Plan {
	productId: string;
	priceId: string;
}

interface GrantRow {
	id: string;
	benefit_id: string;
	status: string;
	granted_at: Date | null;
}

describe.skipIf(skip !== null)("plan changes (real PostgreSQL)", () => {
	let kit: TestDatabase;
	let context: PaymentContext;
	let seq = 0;

	beforeAll(async () => {
		kit = await createTestDatabase();
		context = partialFake<PaymentRequestContext>({
			options: { version: DEFAULT_VERSION },
			version: DEFAULT_VERSION,
			appName: "test",
			baseURL: "https://merchant.example.com",
			tunnelURL: "",
			adapter: kit.adapter,
			internalAdapter: kit.internalAdapter,
			runtimeEvents: createRuntimeEvents(),
			requestId: "plan-change-test",
			plugins: [],
			pluginEvents: {},
			logger: {
				info: () => {},
				warn: () => {},
				error: () => {},
				set: () => {},
				logWarning: () => {},
				flush: async () => {},
			},
		});
	}, 120_000);

	afterAll(async () => {
		await kit?.teardown();
	});

	beforeEach(async () => {
		await kit.reset();
	});

	const invoke = async (
		endpoint: PlanEndpoint,
		input: {
			method: "POST" | "PUT" | "DELETE";
			body?: PlanRequestBody;
			params?: Record<string, string>;
		},
	) => {
		// SAFETY: better-call endpoints accept direct-call input objects in integration tests.
		const direct = endpoint as DirectEndpoint;
		// SAFETY: asResponse: true makes better-call return a Response.
		const response = (await direct({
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

	const seedBenefit = (
		type: BenefitType,
		properties: BenefitResponse["properties"] = {},
	) => {
		seq += 1;
		return kit.internalAdapter.createBenefit({
			type,
			name: `Plan benefit ${seq}`,
			slug: `plan-benefit-${Date.now()}-${seq}`,
			properties,
		});
	};

	const seedFlag = () => {
		seq += 1;
		return seedBenefit(BenefitType.FEATURE_FLAG, { flag: `flag-${seq}` });
	};

	const seedCredits = async () => {
		seq += 1;
		const meter = await kit.internalAdapter.createMeter(
			meterCreateSchema.parse({
				name: `Plan calls ${seq}`,
				slug: `plan_calls_${Date.now()}_${seq}`,
				event_name: `plan.call.${seq}`,
				aggregation: UsageAggregation.SUM,
				aggregation_property: "quantity",
				active: true,
			}),
		);
		return seedBenefit(BenefitType.CREDITS, {
			meter_slug: meter.slug,
			units: 100,
		});
	};

	const seedPlan = async (benefitIds: string[]): Promise<Plan> => {
		seq += 1;
		const product = await kit.internalAdapter.createProduct(
			productCreateRequestSchema.parse({
				name: `Plan ${Date.now()}-${seq}`,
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
		for (const benefitId of benefitIds) {
			await kit.internalAdapter.attachProductBenefit(product.id, benefitId);
		}
		return { productId: product.id, priceId: price.id };
	};

	const subscribe = async (plans: Plan[]) => {
		seq += 1;
		const customer = await kit.internalAdapter.createCustomer({
			email: `plan-change-${Date.now()}-${seq}@example.com`,
			first_name: "Wanjiru",
			phone_number: `+2547${String(seq).padStart(8, "0")}`,
		});
		const subscription = await kit.internalAdapter.createSubscription({
			customer_id: customer.id,
			items: plans.map((plan) => ({ price_id: plan.priceId, quantity: 1 })),
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 7,
			cancel_at_period_end: false,
		});
		await setStatus(subscription.id, SubscriptionStatus.ACTIVE);
		await grantBenefitsForPurchase(context, {
			customerId: customer.id,
			productIds: plans.map((plan) => plan.productId),
			subscriptionId: subscription.id,
		});
		return { customerId: customer.id, subscriptionId: subscription.id };
	};

	const setStatus = (subscriptionId: string, status: SubscriptionStatus) =>
		kit.pool.query(`update subscriptions set status = $2 where id = $1`, [
			stripPrefix(subscriptionId),
			status,
		]);

	const switchPlan = (subscriptionId: string, plans: Plan[], quantity = 1) =>
		invoke(updateSubscription(rateLimiters), {
			method: "PUT",
			params: { id: subscriptionId },
			body: {
				items: plans.map((plan) => ({ price_id: plan.priceId, quantity })),
				proration_behavior: "NONE",
			},
		});

	const items = (subscriptionId: string) =>
		kit.internalAdapter.findSubscriptionItemsBySubscription(subscriptionId);

	const grants = async (customerId: string) => {
		const { rows } = await kit.pool.query<GrantRow>(
			"select id, benefit_id, status, granted_at from benefit_grants where customer_id = $1",
			[stripPrefix(customerId)],
		);
		return rows;
	};

	const statusByBenefit = async (customerId: string) =>
		Object.fromEntries(
			(await grants(customerId)).map((row) => [row.benefit_id, row.status]),
		);

	const grantedBenefits = async (customerId: string) =>
		(await grants(customerId))
			.filter((row) => row.status === BenefitGrantStatus.GRANTED)
			.map((row) => row.benefit_id)
			.sort();

	const grantEventCount = async () => {
		const { rows } = await kit.pool.query<{ total: string }>(
			"select count(*) as total from events where type in ($1, $2, $3)",
			[
				EventsEnum.BENEFIT_GRANT_GRANTED,
				EventsEnum.BENEFIT_GRANT_REVOKED,
				EventsEnum.BENEFIT_GRANT_FAILED,
			],
		);
		return Number(rows[0]?.total ?? 0);
	};

	const id = (benefit: { id: string }) => stripPrefix(benefit.id);

	test("a plan change reconciles all grants past the first hundred", async () => {
		const flags = [];
		for (let index = 0; index < 101; index++) flags.push(await seedFlag());
		const plan = await seedPlan(flags.map((flag) => flag.id));
		const base = await seedPlan([]);
		const { customerId, subscriptionId } = await subscribe([base]);
		expect(
			await kit.internalAdapter.findBenefitsForProducts([plan.productId]),
		).toHaveLength(101);
		await switchPlan(subscriptionId, [plan]);
		expect(await grantedBenefits(customerId)).toHaveLength(101);
		await switchPlan(subscriptionId, [base]);
		expect(await grantedBenefits(customerId)).toEqual([]);
	}, 60000);

	test("a plan change survives a failed benefit transaction and concurrent replay", async () => {
		const pro = await seedFlag();
		const team = await seedFlag();
		const { customerId, subscriptionId } = await subscribe([
			await seedPlan([pro.id]),
		]);
		const next = await seedPlan([team.id]);
		const store = kit.internalAdapter;
		const pending = () =>
			store.listPendingPluginHookDeliveries({
				benefitsBefore: new Date(Date.now() + 60000),
				limit: 20,
			});
		await kit.pool.query(
			"alter table benefit_grants add constraint simulate_failure check (false) not valid",
		);
		try {
			await switchPlan(subscriptionId, [next]);
			expect(await grantedBenefits(customerId)).toEqual([id(pro)]);
		} finally {
			await kit.pool.query(
				"alter table benefit_grants drop constraint simulate_failure",
			);
		}
		expect(await store.listPendingPluginHookDeliveries({ limit: 10 })).toEqual(
			[],
		);
		const [work] = await pending();
		if (!work) throw new Error("Missing committed benefit work");
		expect(work.claimed_at).toBeNull();
		const count = await grantEventCount();
		await Promise.all([
			deliverBenefitWork(context, work),
			deliverBenefitWork(context, work),
		]);
		await deliverBenefitWork(context, work);
		expect(await pending()).toEqual([]);
		expect(await grantEventCount()).toBe(count + 2);
		expect(await statusByBenefit(customerId)).toEqual({
			[id(pro)]: BenefitGrantStatus.REVOKED,
			[id(team)]: BenefitGrantStatus.GRANTED,
		});
	}, 30000);

	test("upgrade grants Team and revokes Pro", async () => {
		const proFlag = await seedFlag();
		const teamFlag = await seedFlag();
		const pro = await seedPlan([proFlag.id]);
		const team = await seedPlan([teamFlag.id]);
		const { customerId, subscriptionId } = await subscribe([pro]);

		await switchPlan(subscriptionId, [team]);

		expect(await statusByBenefit(customerId)).toEqual({
			[id(proFlag)]: BenefitGrantStatus.REVOKED,
			[id(teamFlag)]: BenefitGrantStatus.GRANTED,
		});
	}, 30_000);

	test("downgrade revokes the higher plan's flag", async () => {
		const reports = await seedFlag();
		const audit = await seedFlag();
		const team = await seedPlan([reports.id, audit.id]);
		const pro = await seedPlan([reports.id]);
		const { customerId, subscriptionId } = await subscribe([team]);

		await switchPlan(subscriptionId, [pro]);

		expect(await statusByBenefit(customerId)).toEqual({
			[id(reports)]: BenefitGrantStatus.GRANTED,
			[id(audit)]: BenefitGrantStatus.REVOKED,
		});
	}, 30_000);

	test("a benefit on both plans is untouched", async () => {
		const shared = await seedFlag();
		const pro = await seedPlan([shared.id]);
		const team = await seedPlan([shared.id]);
		const { customerId, subscriptionId } = await subscribe([pro]);
		const [before] = await grants(customerId);
		const eventsBefore = await grantEventCount();

		await switchPlan(subscriptionId, [team]);

		expect(await grants(customerId)).toEqual([before]);
		expect(before?.status).toBe(BenefitGrantStatus.GRANTED);
		expect(await grantEventCount()).toBe(eventsBefore);
	}, 30_000);

	test("quantity-only change does nothing", async () => {
		const flag = await seedFlag();
		const pro = await seedPlan([flag.id]);
		const { customerId, subscriptionId } = await subscribe([pro]);
		const before = await grants(customerId);
		const eventsBefore = await grantEventCount();

		const [item] = await items(subscriptionId);
		if (!item) throw new Error("subscription has no items");
		await invoke(updateSubscriptionItem(rateLimiters), {
			method: "PUT",
			params: { id: item.id },
			body: { quantity: 3, proration_behavior: "NONE" },
		});
		await switchPlan(subscriptionId, [pro], 5);

		expect(await grants(customerId)).toEqual(before);
		expect(await grantEventCount()).toBe(eventsBefore);
	}, 30_000);

	test("quantity-only change does not grant an inactive benefit the plan carries", async () => {
		const flag = await seedFlag();
		await kit.internalAdapter.updateBenefit(flag.id, { active: false });
		const pro = await seedPlan([flag.id]);
		const { customerId, subscriptionId } = await subscribe([pro]);
		const eventsBefore = await grantEventCount();

		await switchPlan(subscriptionId, [pro], 4);

		expect(await grants(customerId)).toEqual([]);
		expect(await grantEventCount()).toBe(eventsBefore);
	}, 30_000);

	test("A to B to A leaves one credit row and one license key", async () => {
		const credits = await seedCredits();
		const license = await seedBenefit(BenefitType.LICENSE_KEYS);
		const flag = await seedFlag();
		const planA = await seedPlan([credits.id, license.id]);
		const planB = await seedPlan([flag.id]);
		const { customerId, subscriptionId } = await subscribe([planA]);

		await switchPlan(subscriptionId, [planB]);
		await switchPlan(subscriptionId, [planA]);

		const { rows: creditRows } = await kit.pool.query<{ amount: number }>(
			"select amount from customer_meter_credits where customer_id = $1",
			[stripPrefix(customerId)],
		);
		const { rows: keyRows } = await kit.pool.query<{ status: string }>(
			"select status from license_keys where customer_id = $1",
			[stripPrefix(customerId)],
		);
		expect({
			grants: await statusByBenefit(customerId),
			credits: creditRows.map((row) => Number(row.amount)),
			keys: keyRows.map((row) => row.status),
		}).toEqual({
			grants: {
				[id(credits)]: BenefitGrantStatus.GRANTED,
				[id(license)]: BenefitGrantStatus.GRANTED,
				[id(flag)]: BenefitGrantStatus.REVOKED,
			},
			credits: [100],
			keys: [LicenseKeyStatus.GRANTED],
		});
	}, 30_000);

	test("two overlapping plan changes leave only the final plan's benefits", async () => {
		for (let round = 0; round < 10; round += 1) {
			const flagA = await seedFlag();
			const flagB = await seedFlag();
			const flagC = await seedFlag();
			const planA = await seedPlan([flagA.id]);
			const planB = await seedPlan([flagB.id]);
			const planC = await seedPlan([flagC.id]);
			const { customerId, subscriptionId } = await subscribe([planA]);

			await Promise.all([
				switchPlan(subscriptionId, [planB]),
				switchPlan(subscriptionId, [planC]),
			]);

			const [finalItem] = await items(subscriptionId);
			const expected =
				stripPrefix(finalItem?.price_id ?? "") === stripPrefix(planB.priceId)
					? id(flagB)
					: id(flagC);
			expect(await grantedBenefits(customerId)).toEqual([expected]);
		}
	}, 120_000);

	test("recovery after a plan change revives only the current plan's benefits", async () => {
		const proFlag = await seedFlag();
		const teamFlag = await seedFlag();
		const pro = await seedPlan([proFlag.id]);
		const team = await seedPlan([teamFlag.id]);
		const { customerId, subscriptionId } = await subscribe([pro]);
		await switchPlan(subscriptionId, [team]);

		await setStatus(subscriptionId, SubscriptionStatus.UNPAID);
		await revokeBenefitsForScope(context, { customerId, subscriptionId });
		const before =
			await kit.internalAdapter.findSubscriptionById(subscriptionId);
		await setStatus(subscriptionId, SubscriptionStatus.ACTIVE);
		const after =
			await kit.internalAdapter.findSubscriptionById(subscriptionId);
		if (!before || !after) throw new Error("subscription not found");
		const event = await kit.internalAdapter.createEvent({
			type: EventsEnum.SUBSCRIPTION_UPDATED,
			data: {
				subscription: after,
				previous_attributes: { status: before.status },
			},
			object_type: "subscription",
			object_id: stripPrefix(after.id),
			api_version: DEFAULT_VERSION,
			request_id: "plan-change-recovery",
			idempotency_key: generateEventIdempotencyKey(
				EventsEnum.SUBSCRIPTION_UPDATED,
				`${stripPrefix(after.id)}:recovered`,
			),
		});

		await runSubscriptionRestoredEffects(context, { before, after, event });

		expect(await statusByBenefit(customerId)).toEqual({
			[id(proFlag)]: BenefitGrantStatus.REVOKED,
			[id(teamFlag)]: BenefitGrantStatus.GRANTED,
		});
	}, 30_000);

	test("deleting the last item carrying a benefit revokes it", async () => {
		const core = await seedFlag();
		const addon = await seedFlag();
		const base = await seedPlan([core.id]);
		const extra = await seedPlan([core.id, addon.id]);
		const { customerId, subscriptionId } = await subscribe([base, extra]);
		const coreGrantBefore = (await grants(customerId)).find(
			(row) => row.benefit_id === id(core),
		);
		const extraItem = (await items(subscriptionId)).find(
			(item) => stripPrefix(item.price_id) === stripPrefix(extra.priceId),
		);
		if (!extraItem) throw new Error("extra item not found");

		await invoke(deleteSubscriptionItem(rateLimiters), {
			method: "DELETE",
			params: { id: extraItem.id },
		});

		const after = await grants(customerId);
		expect(
			Object.fromEntries(after.map((row) => [row.benefit_id, row.status])),
		).toEqual({
			[id(core)]: BenefitGrantStatus.GRANTED,
			[id(addon)]: BenefitGrantStatus.REVOKED,
		});
		expect(after.find((row) => row.benefit_id === id(core))).toEqual(
			coreGrantBefore,
		);
	}, 30_000);

	test("adding an item grants its product's benefits", async () => {
		const core = await seedFlag();
		const addon = await seedFlag();
		const base = await seedPlan([core.id]);
		const extra = await seedPlan([addon.id]);
		const { customerId, subscriptionId } = await subscribe([base]);

		await invoke(createSubscriptionItem(rateLimiters), {
			method: "POST",
			body: {
				subscription_id: subscriptionId,
				price_id: extra.priceId,
				quantity: 1,
				proration_behavior: "NONE",
			},
		});

		expect(await statusByBenefit(customerId)).toEqual({
			[id(core)]: BenefitGrantStatus.GRANTED,
			[id(addon)]: BenefitGrantStatus.GRANTED,
		});
	}, 30_000);

	test("changing an item's price swaps the benefits", async () => {
		const proFlag = await seedFlag();
		const teamFlag = await seedFlag();
		const pro = await seedPlan([proFlag.id]);
		const team = await seedPlan([teamFlag.id]);
		const { customerId, subscriptionId } = await subscribe([pro]);
		const [item] = await items(subscriptionId);
		if (!item) throw new Error("subscription has no items");

		await invoke(updateSubscriptionItem(rateLimiters), {
			method: "PUT",
			params: { id: item.id },
			body: { price_id: team.priceId, proration_behavior: "NONE" },
		});

		expect(await statusByBenefit(customerId)).toEqual({
			[id(proFlag)]: BenefitGrantStatus.REVOKED,
			[id(teamFlag)]: BenefitGrantStatus.GRANTED,
		});
	}, 30_000);
});

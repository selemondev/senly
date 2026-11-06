import {
	BenefitFulfillmentStatus,
	BenefitGrantStatus,
	BenefitType,
	CollectionMethod,
	Currency,
	LicenseKeyStatus,
	PaymentProviders,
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

import { buildCustomerState } from "@/core/benefits/customer-state";
import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import { stripPrefix } from "@/core/db/utils";
import {
	customerStateSchema,
	meterCreateSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const AMOUNT = 10_000;
const DAY_SECONDS = 24 * 60 * 60;

describe.skipIf(skip !== null)("buildCustomerState (real PostgreSQL)", () => {
	let kit: TestDatabase;
	let context: PaymentContext;
	let seq = 0;

	beforeAll(async () => {
		kit = await createTestDatabase();
		context = {
			options: { version: DEFAULT_VERSION },
			version: DEFAULT_VERSION,
			appName: "test",
			baseURL: "https://merchant.example.com",
			tunnelURL: "",
			adapter: kit.adapter,
			internalAdapter: kit.internalAdapter,
			runtimeEvents: { emit: <T>(value: T) => value },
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

	beforeEach(async () => {
		await kit.reset();
	});

	const seedCustomer = (testClockId?: string) => {
		seq += 1;
		return kit.internalAdapter.createCustomer({
			email: `state-${Date.now()}-${seq}@example.com`,
			first_name: "Njeri",
			phone_number: `+2547${String(seq).padStart(8, "0")}`,
			...(testClockId ? { test_clock_id: testClockId } : {}),
		});
	};

	const seedIntent = (customerId: string) =>
		kit.internalAdapter.createPaymentIntent({
			amount: AMOUNT,
			currency: Currency.KES,
			phone_number: "+254700000002",
			customer_id: customerId,
			provider: PaymentProviders.DARAJA,
		});

	const seedBenefit = (
		type: BenefitType,
		properties: Record<string, unknown> = {},
	) => {
		seq += 1;
		return kit.internalAdapter.createBenefit({
			type,
			name: `${type} benefit ${seq}`,
			slug: `state-${type.toLowerCase().replaceAll("_", "-")}-${Date.now()}-${seq}`,
			properties,
		});
	};

	const seedMeter = () => {
		seq += 1;
		return kit.internalAdapter.createMeter(
			meterCreateSchema.parse({
				name: `State calls ${seq}`,
				slug: `state_calls_${Date.now()}_${seq}`,
				event_name: `state.call.${seq}`,
				aggregation: UsageAggregation.SUM,
				aggregation_property: "quantity",
				active: true,
			}),
		);
	};

	const seedSubscription = async (customerId: string, benefitIds: string[]) => {
		seq += 1;
		const product = await kit.internalAdapter.createProduct(
			productCreateRequestSchema.parse({
				name: `State plan ${Date.now()}-${seq}`,
				type: Product.SERVICE,
			}),
		);
		for (const benefitId of benefitIds) {
			await kit.internalAdapter.attachProductBenefit(product.id, benefitId);
		}
		const price = await kit.internalAdapter.createPrice(
			priceCreateSchema.parse({
				product_id: product.id,
				unit_amount: AMOUNT,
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
		await setSubscriptionStatus(subscription.id, SubscriptionStatus.ACTIVE);
		return subscription;
	};

	const setSubscriptionStatus = (
		subscriptionId: string,
		status: SubscriptionStatus,
	) =>
		kit.pool.query("update subscriptions set status = $2 where id = $1", [
			stripPrefix(subscriptionId),
			status,
		]);

	const grantForPayment = async (customerId: string, benefitId: string) => {
		const intent = await seedIntent(customerId);
		await grantBenefitsForPurchase(context, {
			customerId,
			benefitIds: [benefitId],
			paymentIntentId: intent.id,
		});
		const [grant] = await kit.internalAdapter.findBenefitGrantsByPaymentIntent(
			intent.id,
		);
		if (!grant) throw new Error("grant was not created");
		expect(grant.status).toBe(BenefitGrantStatus.GRANTED);
		return { grant, intent };
	};

	const setGrantedAt = (grantId: string, unixSeconds: number) =>
		kit.pool.query(
			"update benefit_grants set granted_at = to_timestamp($2) where id = $1",
			[stripPrefix(grantId), unixSeconds],
		);

	const stateOf = async (customerId: string) => {
		const state = await buildCustomerState(kit.internalAdapter, customerId);
		if (!state) throw new Error("state was null");
		return state;
	};

	test("CUSTOM entry carries the benefit and a payment-sourced grant", async () => {
		const customer = await seedCustomer();
		const benefit = await seedBenefit(BenefitType.CUSTOM, { note: "Support" });
		const { grant, intent } = await grantForPayment(customer.id, benefit.id);

		const state = await stateOf(customer.id);

		expect(state).toMatchObject({
			object: "customer_state",
			customer_id: customer.id,
		});
		expect(state.benefits).toEqual([
			{
				benefit_id: benefit.id,
				slug: benefit.slug,
				name: benefit.name,
				type: "CUSTOM",
				grants: [
					{
						id: grant.id,
						granted_at: grant.granted_at,
						properties: { note: "Support" },
						source: { kind: "payment", payment_intent_id: intent.id },
					},
				],
			},
		]);
	});

	test("FEATURE_FLAG entry reads its flag", async () => {
		const customer = await seedCustomer();
		const benefit = await seedBenefit(BenefitType.FEATURE_FLAG, {
			flag: "beta-reports",
		});
		await grantForPayment(customer.id, benefit.id);

		const [entry] = (await stateOf(customer.id)).benefits;

		expect(entry).toMatchObject({ type: "FEATURE_FLAG", flag: "beta-reports" });
	});

	test("CREDITS units come from the newest grant snapshot and available from the balance row", async () => {
		const customer = await seedCustomer();
		const meter = await seedMeter();
		const benefit = await seedBenefit(BenefitType.CREDITS, {
			meter_slug: meter.slug,
			units: 100,
		});
		const first = await grantForPayment(customer.id, benefit.id);
		await setGrantedAt(
			first.grant.id,
			Math.floor(Date.now() / 1000) - DAY_SECONDS,
		);
		await kit.internalAdapter.updateBenefit(benefit.id, {
			properties: { meter_slug: meter.slug, units: 250 },
		});
		await grantForPayment(customer.id, benefit.id);
		await kit.internalAdapter.updateBenefit(benefit.id, {
			properties: { meter_slug: meter.slug, units: 999 },
		});
		await kit.pool.query(
			"update customer_meter_credit_balances set available = 40 where customer_id = $1 and meter_id = $2",
			[stripPrefix(customer.id), stripPrefix(meter.id)],
		);
		const { rows } = await kit.pool.query<{ available: string }>(
			"select available from customer_meter_credit_balances where customer_id = $1 and meter_id = $2",
			[stripPrefix(customer.id), stripPrefix(meter.id)],
		);

		const [entry] = (await stateOf(customer.id)).benefits;

		expect(entry).toMatchObject({
			type: "CREDITS",
			meter_slug: meter.slug,
			units: 250,
			available: Number(rows[0]?.available),
		});
		expect(Number(rows[0]?.available)).toBe(40);
	});

	test("LICENSE_KEYS lists every key of every live grant, including a REVOKED key", async () => {
		const customer = await seedCustomer();
		const benefit = await seedBenefit(BenefitType.LICENSE_KEYS);
		const first = await grantForPayment(customer.id, benefit.id);
		const second = await grantForPayment(customer.id, benefit.id);
		const [firstKey] = await kit.internalAdapter.findLicenseKeysByGrant(
			first.grant.id,
		);
		const [secondKey] = await kit.internalAdapter.findLicenseKeysByGrant(
			second.grant.id,
		);
		if (!firstKey || !secondKey) throw new Error("license keys missing");
		await kit.internalAdapter.updateLicenseKeyStatusIfCurrent(
			firstKey.id,
			[LicenseKeyStatus.GRANTED],
			LicenseKeyStatus.REVOKED,
		);

		const [entry] = (await stateOf(customer.id)).benefits;

		expect(entry?.type).toBe("LICENSE_KEYS");
		if (entry?.type !== "LICENSE_KEYS") return;
		expect(
			[...entry.license_keys].sort((a, b) => a.id.localeCompare(b.id)),
		).toEqual(
			[
				{
					id: firstKey.id,
					grant_id: first.grant.id,
					display_key: firstKey.display_key,
					status: "REVOKED",
					expires_at: null,
				},
				{
					id: secondKey.id,
					grant_id: second.grant.id,
					display_key: secondKey.display_key,
					status: "GRANTED",
					expires_at: null,
				},
			].sort((a, b) => a.id.localeCompare(b.id)),
		);
		expect(JSON.stringify(entry)).not.toContain(firstKey.key);
		expect(JSON.stringify(entry)).not.toContain(secondKey.key);
	});

	test("FILE_DOWNLOADS lists each file's filename and size from the current benefit", async () => {
		const customer = await seedCustomer();
		const benefit = await seedBenefit(BenefitType.FILE_DOWNLOADS);
		await grantForPayment(customer.id, benefit.id);
		const file = await kit.internalAdapter.createBenefitFile({
			benefit_id: benefit.id,
			storage_key: `benefits/${stripPrefix(benefit.id)}/guide.pdf`,
			filename: "guide.pdf",
			size: 2048,
		});

		const [entry] = (await stateOf(customer.id)).benefits;

		expect(entry).toMatchObject({
			type: "FILE_DOWNLOADS",
			files: [{ id: file.id, filename: "guide.pdf", size: 2048 }],
		});
		expect(JSON.stringify(entry)).not.toContain(file.storage_key);
	});

	test("DISCORD reads PENDING and unlinked before any fulfillment row, then the row's status and the link", async () => {
		const customer = await seedCustomer();
		const benefit = await seedBenefit(BenefitType.DISCORD, {
			guild_id: "123456789",
		});
		const { grant } = await grantForPayment(customer.id, benefit.id);

		const [before] = (await stateOf(customer.id)).benefits;
		expect(before).toMatchObject({
			type: "DISCORD",
			fulfillments: [{ grant_id: grant.id, status: "PENDING", linked: false }],
		});

		await kit.internalAdapter.upsertBenefitOauthLink({
			customer_id: customer.id,
			provider: "DISCORD",
			external_id: "discord-user-1",
			access_token: "secret-access-token",
		});
		await kit.internalAdapter.createBenefitFulfillment({
			benefit_grant_id: grant.id,
			provider: "DISCORD",
			status: BenefitFulfillmentStatus.DELIVERED,
		});

		const [after] = (await stateOf(customer.id)).benefits;
		expect(after).toMatchObject({
			type: "DISCORD",
			fulfillments: [{ grant_id: grant.id, status: "DELIVERED", linked: true }],
		});
		expect(JSON.stringify(after)).not.toContain("secret-access-token");
	});

	test("GITHUB_REPOSITORY needs a link and SLACK_CONNECT is always linked", async () => {
		const customer = await seedCustomer();
		const github = await seedBenefit(BenefitType.GITHUB_REPOSITORY, {
			owner: "senly",
			repository: "examples",
		});
		const slack = await seedBenefit(BenefitType.SLACK_CONNECT, {
			channel_id: "C123",
		});
		await grantForPayment(customer.id, github.id);
		await grantForPayment(customer.id, slack.id);

		const { benefits } = await stateOf(customer.id);

		expect(
			benefits.find((entry) => entry.benefit_id === github.id),
		).toMatchObject({
			type: "GITHUB_REPOSITORY",
			fulfillments: [{ status: "PENDING", linked: false }],
		});
		expect(
			benefits.find((entry) => entry.benefit_id === slack.id),
		).toMatchObject({
			type: "SLACK_CONNECT",
			fulfillments: [{ status: "PENDING", linked: true }],
		});
	});

	test("a subscription grant carries the subscription's status and period", async () => {
		const customer = await seedCustomer();
		const benefit = await seedBenefit(BenefitType.CUSTOM);
		const subscription = await seedSubscription(customer.id, [benefit.id]);
		await grantBenefitsForPurchase(context, {
			customerId: customer.id,
			benefitIds: [benefit.id],
			subscriptionId: subscription.id,
		});

		const [entry] = (await stateOf(customer.id)).benefits;

		expect(entry?.grants[0]?.source).toEqual({
			kind: "subscription",
			subscription_id: subscription.id,
			status: "ACTIVE",
			current_period_end: subscription.current_period_end,
			cancel_at_period_end: false,
		});
	});

	test("excludes a GRANTED grant on a CANCELED subscription", async () => {
		const customer = await seedCustomer();
		const benefit = await seedBenefit(BenefitType.CUSTOM);
		const subscription = await seedSubscription(customer.id, [benefit.id]);
		await grantBenefitsForPurchase(context, {
			customerId: customer.id,
			benefitIds: [benefit.id],
			subscriptionId: subscription.id,
		});
		expect((await stateOf(customer.id)).benefits).toHaveLength(1);

		await setSubscriptionStatus(subscription.id, SubscriptionStatus.CANCELED);
		const grants = await kit.internalAdapter.findGrantedBenefitGrantsForScope(
			customer.id,
			subscription.id,
		);

		expect(grants).toHaveLength(1);
		expect((await stateOf(customer.id)).benefits).toEqual([]);
	});

	test("excludes grants of a deleted benefit", async () => {
		const customer = await seedCustomer();
		const benefit = await seedBenefit(BenefitType.CUSTOM);
		await grantForPayment(customer.id, benefit.id);
		await kit.internalAdapter.softDeleteBenefit(benefit.id);
		const grants = await kit.internalAdapter.findGrantedBenefitGrantsByCustomer(
			customer.id,
		);

		expect(grants).toHaveLength(1);

		expect((await stateOf(customer.id)).benefits).toEqual([]);
	});

	test("keeps an inactive benefit", async () => {
		const customer = await seedCustomer();
		const benefit = await seedBenefit(BenefitType.CUSTOM);
		await grantForPayment(customer.id, benefit.id);
		await kit.internalAdapter.updateBenefit(benefit.id, { active: false });

		const { benefits } = await stateOf(customer.id);

		expect(benefits.map((entry) => entry.benefit_id)).toEqual([benefit.id]);
	});

	test("excludes PENDING, FAILED and REVOKED grants", async () => {
		const customer = await seedCustomer();
		const benefit = await seedBenefit(BenefitType.CUSTOM);
		const createGrant = async () => {
			const intent = await seedIntent(customer.id);
			return kit.internalAdapter.createBenefitGrant({
				benefit_id: benefit.id,
				customer_id: customer.id,
				payment_intent_id: intent.id,
				properties: {},
			});
		};
		await createGrant();
		const failed = await createGrant();
		await kit.internalAdapter.updateBenefitGrantStatusIfCurrent(
			failed.id,
			[BenefitGrantStatus.PENDING],
			{ status: BenefitGrantStatus.FAILED, error: "provider error" },
		);
		const revoked = await createGrant();
		await kit.internalAdapter.updateBenefitGrantStatusIfCurrent(
			revoked.id,
			[BenefitGrantStatus.PENDING],
			{ status: BenefitGrantStatus.GRANTED, granted_at: new Date() },
		);
		await kit.internalAdapter.updateBenefitGrantStatusIfCurrent(
			revoked.id,
			[BenefitGrantStatus.GRANTED],
			{ status: BenefitGrantStatus.REVOKED, revoked_at: new Date() },
		);

		expect((await stateOf(customer.id)).benefits).toEqual([]);
	});

	test("merges two grants of one benefit into one entry with two grants", async () => {
		const customer = await seedCustomer();
		const benefit = await seedBenefit(BenefitType.CUSTOM);
		const first = await grantForPayment(customer.id, benefit.id);
		const second = await grantForPayment(customer.id, benefit.id);

		const { benefits } = await stateOf(customer.id);

		expect(benefits).toHaveLength(1);
		expect(benefits[0]?.grants.map((grant) => grant.id).sort()).toEqual(
			[first.grant.id, second.grant.id].sort(),
		);
	});

	test("name and flag come from the current benefit", async () => {
		const customer = await seedCustomer();
		const benefit = await seedBenefit(BenefitType.FEATURE_FLAG, {
			flag: "old-flag",
		});
		await grantForPayment(customer.id, benefit.id);
		await kit.internalAdapter.updateBenefit(benefit.id, {
			name: "Renamed benefit",
			properties: { flag: "new-flag" },
		});

		const [entry] = (await stateOf(customer.id)).benefits;

		expect(entry).toMatchObject({
			type: "FEATURE_FLAG",
			name: "Renamed benefit",
			flag: "new-flag",
		});
		expect(entry?.grants[0]?.properties).toEqual({ flag: "old-flag" });
	});

	test("empty benefits for a customer with no grants", async () => {
		const customer = await seedCustomer();

		const state = await stateOf(customer.id);

		expect(state).toEqual({
			object: "customer_state",
			customer_id: customer.id,
			version: await kit.internalAdapter.findCustomerStateVersion(customer.id),
			generated_at: expect.any(Number),
			benefits: [],
		});
	});

	test("null for a deleted customer", async () => {
		const customer = await seedCustomer();
		await kit.internalAdapter.deleteCustomer(customer.id);

		expect(
			await buildCustomerState(kit.internalAdapter, customer.id),
		).toBeNull();
		expect(
			await buildCustomerState(
				kit.internalAdapter,
				"cus_0192d4c1-0000-7000-8000-000000000000",
			),
		).toBeNull();
	});

	test("generated_at follows the customer's test clock", async () => {
		const frozen = new Date("2030-01-01T00:00:00Z");
		const clock = await kit.internalAdapter.createTestClock({
			name: "state clock",
			frozen_time: frozen,
		});
		const customer = await seedCustomer(clock.id);
		const advanced = new Date(frozen.getTime() + 30 * DAY_SECONDS * 1000);
		await kit.internalAdapter.setTestClockTime(clock.id, advanced);

		const state = await stateOf(customer.id);

		expect(state.generated_at).toBe(Math.floor(advanced.getTime() / 1000));
	});

	test("reads the version before the grants", async () => {
		const customer = await seedCustomer();
		const benefit = await seedBenefit(BenefitType.CUSTOM);
		await grantForPayment(customer.id, benefit.id);
		const calls: string[] = [];
		const spied = new Proxy(kit.internalAdapter, {
			get(target, property: keyof InternalAdapter) {
				const value: unknown = target[property];
				if (typeof value !== "function") return value;
				return (...args: unknown[]) => {
					calls.push(String(property));
					return value.apply(target, args);
				};
			},
		}) as InternalAdapter;

		const state = await buildCustomerState(spied, customer.id);

		expect(state?.benefits).toHaveLength(1);
		const versionRead = calls.indexOf("findCustomerStateVersion");
		const firstGrantRead = calls.findIndex((name) => /Grant/.test(name));
		expect(versionRead).toBe(0);
		expect(firstGrantRead).toBeGreaterThan(versionRead);
	});

	test("the result parses with customerStateSchema", async () => {
		const customer = await seedCustomer();
		const meter = await seedMeter();
		const benefits = await Promise.all([
			seedBenefit(BenefitType.CUSTOM),
			seedBenefit(BenefitType.FEATURE_FLAG, { flag: "beta" }),
			seedBenefit(BenefitType.CREDITS, { meter_slug: meter.slug, units: 10 }),
			seedBenefit(BenefitType.LICENSE_KEYS),
			seedBenefit(BenefitType.FILE_DOWNLOADS),
			seedBenefit(BenefitType.DISCORD, { guild_id: "42" }),
		]);
		const subscription = await seedSubscription(
			customer.id,
			benefits.map((benefit) => benefit.id),
		);
		await grantBenefitsForPurchase(context, {
			customerId: customer.id,
			benefitIds: benefits.map((benefit) => benefit.id),
			subscriptionId: subscription.id,
		});
		await grantForPayment(customer.id, benefits[0]?.id ?? "");

		const state = await stateOf(customer.id);

		expect(state.benefits).toHaveLength(benefits.length);
		expect(customerStateSchema.parse(state)).toEqual(state);
	});
});

import {
	BenefitFulfillmentStatus,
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

import {
	grantBenefitsForPurchase,
	revokeBenefitsForScope,
} from "@/core/benefits/grant-service";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	type BenefitResponse,
	meterCreateSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const AMOUNT = 10_000;

describe.skipIf(skip !== null)(
	"grant and revoke state changes (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;
		let seq = 0;

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = partialFake<PaymentContext>({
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
		});

		const withAdapter = (
			overrides: Partial<InternalAdapter>,
		): PaymentContext => ({
			...context,
			internalAdapter: { ...kit.internalAdapter, ...overrides },
		});

		const seedCustomer = () => {
			seq += 1;
			return kit.internalAdapter.createCustomer({
				email: `grant-state-${Date.now()}-${seq}@example.com`,
				first_name: "Njeri",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
		};

		const seedLicenseBenefit = (
			properties: BenefitResponse["properties"] = {},
		) => {
			seq += 1;
			return kit.internalAdapter.createBenefit({
				type: BenefitType.LICENSE_KEYS,
				name: `State license ${seq}`,
				slug: `state-license-${Date.now()}-${seq}`,
				properties,
			});
		};

		const seedCreditsBenefit = async () => {
			seq += 1;
			const meter = await kit.internalAdapter.createMeter(
				meterCreateSchema.parse({
					name: `State calls ${seq}`,
					slug: `state_calls_${Date.now()}_${seq}`,
					event_name: `state.call.${seq}`,
					aggregation: UsageAggregation.SUM,
					aggregation_property: "quantity",
					active: true,
				}),
			);
			return kit.internalAdapter.createBenefit({
				type: BenefitType.CREDITS,
				name: `100 credits ${seq}`,
				slug: `state-credits-${Date.now()}-${seq}`,
				properties: { meter_slug: meter.slug, units: 100 },
			});
		};

		const seedPlanPrice = async (benefitIds: string[]) => {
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
			return kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: AMOUNT,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
		};

		const setSubscriptionStatus = (
			subscriptionId: string,
			status: SubscriptionStatus,
		) =>
			kit.pool.query("update subscriptions set status = $2 where id = $1", [
				stripPrefix(subscriptionId),
				status,
			]);

		const seedSubscription = async (
			customerId: string,
			benefitIds: string[],
		) => {
			const price = await seedPlanPrice(benefitIds);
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

		const switchSubscriptionPrice = (subscriptionId: string, priceId: string) =>
			kit.pool.query(
				"update subscription_items set price_id = $2 where subscription_id = $1",
				[stripPrefix(subscriptionId), stripPrefix(priceId)],
			);

		const stateChanges = async (customerId: string) => {
			const { rows } = await kit.pool.query<{ version: number }>(
				`select (data->>'version')::int as version from events
				 where type = $1 and data->>'customer_id' = $2
				 order by (data->>'version')::int`,
				[EventsEnum.CUSTOMER_STATE_CHANGED, customerId],
			);
			return rows.map((row) => row.version);
		};

		const grantStatuses = async (customerId: string) => {
			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from benefit_grants where customer_id = $1 order by status",
				[stripPrefix(customerId)],
			);
			return rows.map((row) => row.status);
		};

		const licenseKeys = async (customerId: string) => {
			const { rows } = await kit.pool.query<{ id: string; status: string }>(
				"select id, status from license_keys where customer_id = $1 order by id",
				[stripPrefix(customerId)],
			);
			return rows;
		};

		const meterCredits = async (customerId: string) => {
			const { rows } = await kit.pool.query<{ amount: number }>(
				"select amount from customer_meter_credits where customer_id = $1",
				[stripPrefix(customerId)],
			);
			return rows.map((row) => Number(row.amount));
		};

		const grantPlan = async () => {
			const customer = await seedCustomer();
			const license = await seedLicenseBenefit();
			const subscription = await seedSubscription(customer.id, [license.id]);
			const scope = {
				customerId: customer.id,
				benefitIds: [license.id],
				subscriptionId: subscription.id,
			};
			return { customer, license, subscription, scope };
		};

		test("a grant emits one state_changed in its transaction", async () => {
			const { customer, scope } = await grantPlan();

			await grantBenefitsForPurchase(context, scope);

			expect(await grantStatuses(customer.id)).toEqual([
				BenefitGrantStatus.GRANTED,
			]);
			expect(await stateChanges(customer.id)).toEqual([1]);
			expect(
				await kit.internalAdapter.findCustomerStateVersion(customer.id),
			).toBe(1);
		}, 30_000);

		test("a revoke emits one", async () => {
			const { customer, subscription, scope } = await grantPlan();
			await grantBenefitsForPurchase(context, scope);

			await revokeBenefitsForScope(context, {
				customerId: customer.id,
				subscriptionId: subscription.id,
			});

			expect(await grantStatuses(customer.id)).toEqual([
				BenefitGrantStatus.REVOKED,
			]);
			expect(await stateChanges(customer.id)).toEqual([1, 2]);
		}, 30_000);

		test("the no-longer-entitled branch emits none", async () => {
			const { customer, subscription, scope } = await grantPlan();
			await setSubscriptionStatus(subscription.id, SubscriptionStatus.CANCELED);

			await grantBenefitsForPurchase(context, scope);

			expect(await grantStatuses(customer.id)).toEqual([
				BenefitGrantStatus.REVOKED,
			]);
			expect(await stateChanges(customer.id)).toEqual([]);
		}, 30_000);

		test("a grant finishing after the benefit is deleted is revoked", async () => {
			const { customer, license, scope } = await grantPlan();
			const deleteAfterPending = withAdapter({
				createBenefitGrant: async (grant) => {
					const created = await kit.internalAdapter.createBenefitGrant(grant);
					await kit.internalAdapter.softDeleteBenefit(license.id);
					return created;
				},
			});

			await grantBenefitsForPurchase(deleteAfterPending, scope);

			expect(await grantStatuses(customer.id)).toEqual([
				BenefitGrantStatus.REVOKED,
			]);
			expect(await licenseKeys(customer.id)).toEqual([]);
		}, 30_000);

		test("a subscription grant whose benefit is no longer carried is revoked", async () => {
			const { customer, subscription, scope } = await grantPlan();
			const otherPlan = await seedPlanPrice([]);
			const switchAfterPending = withAdapter({
				createBenefitGrant: async (grant) => {
					const created = await kit.internalAdapter.createBenefitGrant(grant);
					await switchSubscriptionPrice(subscription.id, otherPlan.id);
					return created;
				},
			});

			await grantBenefitsForPurchase(switchAfterPending, scope);

			expect(await grantStatuses(customer.id)).toEqual([
				BenefitGrantStatus.REVOKED,
			]);
			expect(await licenseKeys(customer.id)).toEqual([]);
		}, 30_000);

		const grantRevokeRegrant = async () => {
			const customer = await seedCustomer();
			const license = await seedLicenseBenefit();
			const credits = await seedCreditsBenefit();
			const subscription = await seedSubscription(customer.id, [
				license.id,
				credits.id,
			]);
			const scope = {
				customerId: customer.id,
				benefitIds: [license.id, credits.id],
				subscriptionId: subscription.id,
			};
			await grantBenefitsForPurchase(context, scope);
			const keysBefore = await licenseKeys(customer.id);
			await revokeBenefitsForScope(context, {
				customerId: customer.id,
				subscriptionId: subscription.id,
			});
			await grantBenefitsForPurchase(context, scope);
			return { customer, keysBefore };
		};

		test("regrant after revoke inside one second succeeds", async () => {
			const { customer } = await grantRevokeRegrant();

			expect(await grantStatuses(customer.id)).toEqual([
				BenefitGrantStatus.GRANTED,
				BenefitGrantStatus.GRANTED,
			]);
		}, 30_000);

		test("regrant after revoke inserts no second customer_meter_credits row", async () => {
			const { customer } = await grantRevokeRegrant();

			expect(await meterCredits(customer.id)).toEqual([100]);
		}, 30_000);

		test("regrant after revoke reactivates the same license key", async () => {
			const { customer, keysBefore } = await grantRevokeRegrant();

			expect(keysBefore).toHaveLength(1);
			expect(await licenseKeys(customer.id)).toEqual([
				{ id: keysBefore[0]?.id, status: LicenseKeyStatus.GRANTED },
			]);
		}, 30_000);

		test("regrant after a merchant revoked the key issues a new key", async () => {
			const { customer, subscription, scope } = await grantPlan();
			await grantBenefitsForPurchase(context, scope);
			const [issued] = await licenseKeys(customer.id);
			if (!issued) throw new Error("no license key was issued");
			await kit.internalAdapter.updateLicenseKeyStatusIfCurrent(
				addPrefix("license_keys", issued.id),
				[LicenseKeyStatus.GRANTED],
				LicenseKeyStatus.REVOKED,
			);
			await revokeBenefitsForScope(context, {
				customerId: customer.id,
				subscriptionId: subscription.id,
			});

			await grantBenefitsForPurchase(context, scope);

			const keys = await licenseKeys(customer.id);
			expect(keys).toHaveLength(2);
			expect(keys[0]).toEqual({
				id: issued.id,
				status: LicenseKeyStatus.REVOKED,
			});
			expect(keys[1]?.status).toBe(LicenseKeyStatus.GRANTED);
		}, 30_000);

		test("regrant reactivates the later key when two keys share a creation second", async () => {
			const { customer, subscription, scope } = await grantPlan();
			const revokeScope = () =>
				revokeBenefitsForScope(context, {
					customerId: customer.id,
					subscriptionId: subscription.id,
				});
			await grantBenefitsForPurchase(context, scope);
			const [first] = await licenseKeys(customer.id);
			if (!first) throw new Error("no license key was issued");
			await kit.internalAdapter.updateLicenseKeyStatusIfCurrent(
				addPrefix("license_keys", first.id),
				[LicenseKeyStatus.GRANTED],
				LicenseKeyStatus.REVOKED,
			);
			await revokeScope();
			await grantBenefitsForPurchase(context, scope);
			const second = (await licenseKeys(customer.id)).find(
				(key) => key.id !== first.id,
			);
			if (!second) throw new Error("no second license key was issued");
			await revokeScope();
			await kit.pool.query(
				"update license_keys set created_at = date_trunc('second', now()) where customer_id = $1",
				[stripPrefix(customer.id)],
			);

			await grantBenefitsForPurchase(context, scope);

			expect(await licenseKeys(customer.id)).toEqual([
				{ id: first.id, status: LicenseKeyStatus.REVOKED },
				{ id: second.id, status: LicenseKeyStatus.GRANTED },
			]);
		}, 30_000);

		test("regrant after the key expired reactivates the same key with a future expiry", async () => {
			const customer = await seedCustomer();
			const license = await seedLicenseBenefit({ expires_days: 30 });
			const subscription = await seedSubscription(customer.id, [license.id]);
			const scope = {
				customerId: customer.id,
				benefitIds: [license.id],
				subscriptionId: subscription.id,
			};
			await grantBenefitsForPurchase(context, scope);
			const [issued] = await licenseKeys(customer.id);
			await kit.pool.query(
				"update license_keys set expires_at = $2 where id = $1",
				[issued?.id, new Date(Date.now() - 24 * 60 * 60 * 1000)],
			);
			await revokeBenefitsForScope(context, {
				customerId: customer.id,
				subscriptionId: subscription.id,
			});

			await grantBenefitsForPurchase(context, scope);

			const { rows } = await kit.pool.query<{
				id: string;
				status: string;
				expires_at: Date;
			}>(
				"select id, status, expires_at from license_keys where customer_id = $1",
				[stripPrefix(customer.id)],
			);
			expect(rows).toHaveLength(1);
			expect(rows[0]?.id).toBe(issued?.id);
			expect(rows[0]?.status).toBe(LicenseKeyStatus.GRANTED);
			expect(new Date(rows[0]?.expires_at ?? 0).getTime()).toBeGreaterThan(
				Date.now() + 29 * 24 * 60 * 60 * 1000,
			);
		}, 30_000);

		test("a grant does not wait on another grant of the same benefit", async () => {
			const license = await seedLicenseBenefit();
			const first = await seedCustomer();
			const second = await seedCustomer();
			const firstSubscription = await seedSubscription(first.id, [license.id]);
			const secondSubscription = await seedSubscription(second.id, [
				license.id,
			]);

			const locked = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			const holdAfterShareLock = withAdapter({
				shareLockLiveBenefit: async (benefitId) => {
					const live =
						await kit.internalAdapter.shareLockLiveBenefit(benefitId);
					locked.resolve();
					await release.promise;
					return live;
				},
			});

			const held = grantBenefitsForPurchase(holdAfterShareLock, {
				customerId: first.id,
				benefitIds: [license.id],
				subscriptionId: firstSubscription.id,
			});
			await locked.promise;
			const other = grantBenefitsForPurchase(context, {
				customerId: second.id,
				benefitIds: [license.id],
				subscriptionId: secondSubscription.id,
			});
			const bound = Promise.withResolvers<"held">();
			const timer = setTimeout(() => bound.resolve("held"), 5_000);
			try {
				const settledFirst = await Promise.race([
					other.then(() => "other" as const),
					bound.promise,
				]);

				expect(settledFirst).toBe("other");
				expect(await grantStatuses(second.id)).toEqual([
					BenefitGrantStatus.GRANTED,
				]);
				expect(await grantStatuses(first.id)).toEqual([
					BenefitGrantStatus.PENDING,
				]);
			} finally {
				clearTimeout(timer);
				release.resolve();
				await Promise.all([held, other]);
			}

			expect(await grantStatuses(first.id)).toEqual([
				BenefitGrantStatus.GRANTED,
			]);
		}, 30_000);

		const revokeDeliveredFulfillment = async (
			type: BenefitType,
			provider: "SLACK_CONNECT" | "DISCORD",
			status: BenefitFulfillmentStatus = BenefitFulfillmentStatus.DELIVERED,
		) => {
			seq += 1;
			const customer = await seedCustomer();
			const benefit = await kit.internalAdapter.createBenefit({
				type,
				name: `Delivered ${seq}`,
				slug: `delivered-${Date.now()}-${seq}`,
				properties: {},
			});
			const subscription = await seedSubscription(customer.id, [benefit.id]);
			await grantBenefitsForPurchase(context, {
				customerId: customer.id,
				benefitIds: [benefit.id],
				subscriptionId: subscription.id,
			});
			const { rows } = await kit.pool.query<{ id: string }>(
				"select id from benefit_grants where customer_id = $1",
				[stripPrefix(customer.id)],
			);
			const grantId = addPrefix("benefit_grants", rows[0]?.id ?? "");
			const fulfillment = await kit.internalAdapter.createBenefitFulfillment({
				benefit_grant_id: grantId,
				provider,
				status,
			});

			await revokeBenefitsForScope(context, {
				customerId: customer.id,
				subscriptionId: subscription.id,
			});

			const after =
				await kit.internalAdapter.findBenefitFulfillmentsByGrant(grantId);
			const events = await kit.pool.query<{ type: string }>(
				"select type from events where type = $1 and object_id in ($2, $3)",
				[
					EventsEnum.BENEFIT_GRANT_MANUAL_REVOCATION_REQUIRED,
					fulfillment.id,
					stripPrefix(fulfillment.id),
				],
			);
			return {
				status: after[0]?.status,
				events: events.rows.map((row) => row.type),
			};
		};

		test.each([
			BenefitFulfillmentStatus.PENDING,
			BenefitFulfillmentStatus.FAILED,
		])(
			"revocation during %s delivery requests an external check",
			async (status) => {
				const result = await revokeDeliveredFulfillment(
					BenefitType.DISCORD,
					"DISCORD",
					status,
				);
				expect(result.status).toBe(
					BenefitFulfillmentStatus.REVOCATION_REQUIRED,
				);
				expect(result.events).toEqual([
					EventsEnum.BENEFIT_GRANT_MANUAL_REVOCATION_REQUIRED,
				]);
			},
		);
		test("a revoked Slack Connect grant flags its fulfillment for removal by hand", async () => {
			const result = await revokeDeliveredFulfillment(
				BenefitType.SLACK_CONNECT,
				"SLACK_CONNECT",
			);

			expect(result.status).toBe(BenefitFulfillmentStatus.REVOCATION_REQUIRED);
			expect(result.events).toEqual([
				EventsEnum.BENEFIT_GRANT_MANUAL_REVOCATION_REQUIRED,
			]);
		}, 30_000);

		test("a revoked Discord grant returns its fulfillment to PENDING without that event", async () => {
			const result = await revokeDeliveredFulfillment(
				BenefitType.DISCORD,
				"DISCORD",
			);

			expect(result.status).toBe(BenefitFulfillmentStatus.PENDING);
			expect(result.events).toEqual([]);
		}, 30_000);
	},
);

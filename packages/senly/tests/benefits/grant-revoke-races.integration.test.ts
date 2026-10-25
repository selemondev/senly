import {
	BenefitFulfillmentStatus,
	BenefitGrantStatus,
	BenefitType,
	CollectionMethod,
	Currency,
	LicenseKeyStatus,
	PaymentIntentStatus,
	PaymentProviders,
	Price,
	Product,
	RefundStatus,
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
	revokeBenefitsForSubscriptionBenefits,
} from "@/core/benefits/grant-service";
import { runWithTransaction } from "@/core/context";
import { stripPrefix } from "@/core/db/utils";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import { paymentCapturedPosting } from "@/core/ledger/postings";
import { handleRefundResult } from "@/core/queue/workers/worker";
import {
	meterCreateSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const AMOUNT = 10_000;
const PROVIDER = PaymentProviders.DARAJA;

describe.skipIf(skip !== null)(
	"benefit grant and revoke races (real PostgreSQL)",
	() => {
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

		const seedCustomer = () => {
			seq += 1;
			return kit.internalAdapter.createCustomer({
				email: `race-${Date.now()}-${seq}@example.com`,
				first_name: "Akinyi",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
		};

		const seedPaidIntent = async (customerId: string) => {
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: AMOUNT,
				currency: Currency.KES,
				phone_number: "+254700000002",
				customer_id: customerId,
				provider: PROVIDER,
			});
			await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{ status: PaymentIntentStatus.SUCCEEDED, completed_at: new Date() },
			);
			await runWithTransaction(kit.adapter, async () => {
				await postLedgerGroup(
					kit.adapter,
					paymentCapturedPosting({
						amount: AMOUNT,
						tax: 0,
						sourceId: intent.id,
					}),
				);
			});
			return intent;
		};

		const seedCreditsBenefit = async () => {
			seq += 1;
			const meter = await kit.internalAdapter.createMeter(
				meterCreateSchema.parse({
					name: `Race calls ${seq}`,
					slug: `race_calls_${Date.now()}_${seq}`,
					event_name: `race.call.${seq}`,
					aggregation: UsageAggregation.SUM,
					aggregation_property: "quantity",
					active: true,
				}),
			);
			return kit.internalAdapter.createBenefit({
				type: BenefitType.CREDITS,
				name: `100 credits ${seq}`,
				slug: `race-credits-${Date.now()}-${seq}`,
				properties: { meter_slug: meter.slug, units: 100 },
			});
		};

		const seedLicenseBenefit = () => {
			seq += 1;
			return kit.internalAdapter.createBenefit({
				type: BenefitType.LICENSE_KEYS,
				name: `Race license ${seq}`,
				slug: `race-license-${Date.now()}-${seq}`,
				properties: {},
			});
		};

		const seedPlanPrice = async (benefitIds: string[]) => {
			seq += 1;
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Race plan ${Date.now()}-${seq}`,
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
			return { subscription, price };
		};

		const switchSubscriptionPrice = (subscriptionId: string, priceId: string) =>
			kit.pool.query(
				"update subscription_items set price_id = $2 where subscription_id = $1",
				[stripPrefix(subscriptionId), stripPrefix(priceId)],
			);

		const setSubscriptionStatus = (
			subscriptionId: string,
			status: SubscriptionStatus,
		) =>
			kit.pool.query(`update subscriptions set status = $2 where id = $1`, [
				stripPrefix(subscriptionId),
				status,
			]);

		const creditedUnits = async (customerId: string) => {
			const { rows } = await kit.pool.query<{ total: string }>(
				"select coalesce(sum(amount), 0) as total from customer_meter_credits where customer_id = $1",
				[stripPrefix(customerId)],
			);
			return Number(rows[0]?.total ?? 0);
		};

		const liveLicenseKeys = async (customerId: string) => {
			const { rows } = await kit.pool.query<{ total: string }>(
				"select count(*) as total from license_keys where customer_id = $1 and status = $2",
				[stripPrefix(customerId), LicenseKeyStatus.GRANTED],
			);
			return Number(rows[0]?.total ?? 0);
		};

		const grantStatuses = async (customerId: string) => {
			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from benefit_grants where customer_id = $1 order by status",
				[stripPrefix(customerId)],
			);
			return rows.map((row) => row.status);
		};

		const settleRefund = async (
			customerId: string,
			paymentIntentId: string,
			amount: number,
		) => {
			seq += 1;
			const refund = await kit.internalAdapter.createRefund({
				payment_intent_id: paymentIntentId,
				customer_id: customerId,
				amount,
				currency: Currency.KES,
				provider: PROVIDER,
			});
			await kit.internalAdapter.updateRefundStatusIfCurrent(
				refund.id,
				[RefundStatus.PENDING],
				{ status: RefundStatus.PROCESSING },
			);
			await handleRefundResult(
				{
					refund_id: refund.id,
					provider: PROVIDER,
					provider_account_id: "600000",
					provider_event_id: `race-reversal-${Date.now()}-${seq}`,
					provider_event_payload_hash: `race-hash-${seq}`,
					result_code: 0,
					result_description: "Reversal accepted",
					raw_callback: {},
				},
				context,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
			);
		};

		test("a purchase grant replayed after a full refund grants nothing again", async () => {
			const customer = await seedCustomer();
			const license = await seedLicenseBenefit();
			const credits = await seedCreditsBenefit();
			const intent = await seedPaidIntent(customer.id);
			const grant = () =>
				grantBenefitsForPurchase(context, {
					customerId: customer.id,
					benefitIds: [license.id, credits.id],
					paymentIntentId: intent.id,
				});
			await grant();
			await settleRefund(customer.id, intent.id, AMOUNT);

			await grant();
			await grant();

			expect({
				statuses: await grantStatuses(customer.id),
				credits: await creditedUnits(customer.id),
				liveKeys: await liveLicenseKeys(customer.id),
			}).toEqual({
				statuses: [BenefitGrantStatus.REVOKED, BenefitGrantStatus.REVOKED],
				credits: 100,
				liveKeys: 0,
			});
		}, 30_000);

		test("a fully refunded purchase whose grant lands late grants nothing", async () => {
			const customer = await seedCustomer();
			const license = await seedLicenseBenefit();
			const intent = await seedPaidIntent(customer.id);
			await settleRefund(customer.id, intent.id, AMOUNT);

			await grantBenefitsForPurchase(context, {
				customerId: customer.id,
				benefitIds: [license.id],
				paymentIntentId: intent.id,
			});

			expect(await liveLicenseKeys(customer.id)).toBe(0);
			expect(await grantStatuses(customer.id)).not.toContain(
				BenefitGrantStatus.GRANTED,
			);
		}, 30_000);

		test("a subscription grant that lands after the cancel grants nothing", async () => {
			const customer = await seedCustomer();
			const license = await seedLicenseBenefit();
			const { subscription } = await seedSubscription(customer.id, [
				license.id,
			]);
			await setSubscriptionStatus(subscription.id, SubscriptionStatus.CANCELED);
			await revokeBenefitsForScope(context, {
				customerId: customer.id,
				subscriptionId: subscription.id,
			});

			await grantBenefitsForPurchase(context, {
				customerId: customer.id,
				benefitIds: [license.id],
				subscriptionId: subscription.id,
			});

			expect(await liveLicenseKeys(customer.id)).toBe(0);
			expect(await grantStatuses(customer.id)).not.toContain(
				BenefitGrantStatus.GRANTED,
			);
		}, 30_000);

		test("a revoked delivery is delivered again when the subscription recovers", async () => {
			const customer = await seedCustomer();
			seq += 1;
			const discord = await kit.internalAdapter.createBenefit({
				type: BenefitType.DISCORD,
				name: `Server ${seq}`,
				slug: `race-discord-${Date.now()}-${seq}`,
				properties: { guild_id: "guild_1", role_id: "role_1" },
			});
			const { subscription } = await seedSubscription(customer.id, [
				discord.id,
			]);
			const scope = {
				customerId: customer.id,
				benefitIds: [discord.id],
				subscriptionId: subscription.id,
			};
			await grantBenefitsForPurchase(context, scope);
			const [grant] =
				await kit.internalAdapter.findGrantedBenefitGrantsForScope(
					customer.id,
					subscription.id,
				);
			if (!grant) throw new Error("discord benefit was not granted");
			const fulfillment = await kit.internalAdapter.createBenefitFulfillment({
				benefit_grant_id: grant.id,
				provider: "DISCORD",
			});
			await kit.internalAdapter.updateBenefitFulfillmentStatusIfCurrent(
				fulfillment.id,
				[BenefitFulfillmentStatus.PENDING],
				{ status: BenefitFulfillmentStatus.DELIVERED },
			);

			await setSubscriptionStatus(subscription.id, SubscriptionStatus.UNPAID);
			await revokeBenefitsForScope(context, {
				customerId: customer.id,
				subscriptionId: subscription.id,
			});
			await setSubscriptionStatus(subscription.id, SubscriptionStatus.ACTIVE);
			await grantBenefitsForPurchase(context, scope);

			const [after] = await kit.internalAdapter.findBenefitFulfillmentsByGrant(
				grant.id,
			);
			expect({
				grants: await grantStatuses(customer.id),
				fulfillment: after?.status,
			}).toEqual({
				grants: [BenefitGrantStatus.GRANTED],
				fulfillment: BenefitFulfillmentStatus.PENDING,
			});
		}, 30_000);

		test("50 concurrent grants of one purchase issue one key and one credit pack", async () => {
			const customer = await seedCustomer();
			const license = await seedLicenseBenefit();
			const credits = await seedCreditsBenefit();
			const intent = await seedPaidIntent(customer.id);

			await Promise.all(
				Array.from({ length: 50 }, () =>
					grantBenefitsForPurchase(context, {
						customerId: customer.id,
						benefitIds: [license.id, credits.id],
						paymentIntentId: intent.id,
					}),
				),
			);

			expect({
				statuses: await grantStatuses(customer.id),
				credits: await creditedUnits(customer.id),
				liveKeys: await liveLicenseKeys(customer.id),
			}).toEqual({
				statuses: [BenefitGrantStatus.GRANTED, BenefitGrantStatus.GRANTED],
				credits: 100,
				liveKeys: 1,
			});
		}, 90_000);

		test("a grant racing a full refund never leaves the refunded purchase granted", async () => {
			for (let round = 0; round < 15; round += 1) {
				const customer = await seedCustomer();
				const license = await seedLicenseBenefit();
				const intent = await seedPaidIntent(customer.id);

				await Promise.all([
					grantBenefitsForPurchase(context, {
						customerId: customer.id,
						benefitIds: [license.id],
						paymentIntentId: intent.id,
					}),
					settleRefund(customer.id, intent.id, AMOUNT),
				]);

				expect(await liveLicenseKeys(customer.id)).toBe(0);
			}
		}, 60_000);

		test("a grant racing a cancel never leaves the canceled subscription granted", async () => {
			for (let round = 0; round < 15; round += 1) {
				const customer = await seedCustomer();
				const license = await seedLicenseBenefit();
				const { subscription } = await seedSubscription(customer.id, [
					license.id,
				]);

				await Promise.all([
					grantBenefitsForPurchase(context, {
						customerId: customer.id,
						benefitIds: [license.id],
						subscriptionId: subscription.id,
					}),
					(async () => {
						await setSubscriptionStatus(
							subscription.id,
							SubscriptionStatus.CANCELED,
						);
						await revokeBenefitsForScope(context, {
							customerId: customer.id,
							subscriptionId: subscription.id,
						});
					})(),
				]);

				expect(await liveLicenseKeys(customer.id)).toBe(0);
			}
		}, 60_000);

		const grantMovedOffPlan = async () => {
			const customer = await seedCustomer();
			const license = await seedLicenseBenefit();
			const { subscription, price } = await seedSubscription(customer.id, [
				license.id,
			]);
			await grantBenefitsForPurchase(context, {
				customerId: customer.id,
				benefitIds: [license.id],
				subscriptionId: subscription.id,
			});
			const otherPlan = await seedPlanPrice([]);
			await switchSubscriptionPrice(subscription.id, otherPlan.id);
			return { customer, license, subscription, price };
		};

		test("a scoped revoke revokes a benefit the subscription no longer carries", async () => {
			const { customer, license, subscription } = await grantMovedOffPlan();

			await revokeBenefitsForSubscriptionBenefits(context, {
				customerId: customer.id,
				subscriptionId: subscription.id,
				benefitIds: [license.id],
			});

			expect({
				statuses: await grantStatuses(customer.id),
				liveKeys: await liveLicenseKeys(customer.id),
			}).toEqual({ statuses: [BenefitGrantStatus.REVOKED], liveKeys: 0 });
		}, 30_000);

		test("a scoped revoke skips a benefit the subscription carries again", async () => {
			const { customer, license, subscription, price } =
				await grantMovedOffPlan();
			const switchBackFirst: PaymentContext = {
				...context,
				internalAdapter: {
					...kit.internalAdapter,
					findGrantedBenefitGrantsForScope: async (
						customerId,
						subscriptionId,
					) => {
						const grants =
							await kit.internalAdapter.findGrantedBenefitGrantsForScope(
								customerId,
								subscriptionId,
							);
						await switchSubscriptionPrice(subscriptionId, price.id);
						return grants;
					},
				},
			};

			await revokeBenefitsForSubscriptionBenefits(switchBackFirst, {
				customerId: customer.id,
				subscriptionId: subscription.id,
				benefitIds: [license.id],
			});

			expect({
				statuses: await grantStatuses(customer.id),
				liveKeys: await liveLicenseKeys(customer.id),
			}).toEqual({ statuses: [BenefitGrantStatus.GRANTED], liveKeys: 1 });
		}, 30_000);
	},
);

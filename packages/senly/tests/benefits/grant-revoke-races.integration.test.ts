import {
	BenefitFulfillmentStatus,
	BenefitGrantStatus,
	BenefitType,
	CollectionMethod,
	Currency,
	LicenseKeyStatus,
	PaymentIntentStatus,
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
	vi,
} from "vitest";
import * as z from "zod";

import {
	grantBenefitsForPurchase,
	revokeBenefitsForScope,
	revokeBenefitsForSubscriptionBenefits,
} from "@/core/benefits/grant-service";
import { runWithTransaction } from "@/core/context";
import { stripPrefix } from "@/core/db/utils";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import { paymentCapturedPosting } from "@/core/ledger/postings";
import { handleBenefitFulfillmentSweep } from "@/core/queue/workers/benefit-fulfillment";
import { handleRefundResult } from "@/core/queue/workers/refunds";
import {
	meterCreateSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { KES_MPESA } from "@/test-support/ledger-network";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const AMOUNT = 10_000;
const PROVIDER = "DARAJA";

describe.skipIf(skip !== null)(
	"benefit grant and revoke races (real PostgreSQL)",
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
						...KES_MPESA,
						amount: AMOUNT,
						tax: 0,
						sourceId: intent.id,
					}),
				);
			});
			return intent;
		};

		const seedCreditsMeter = async () => {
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
			return meter.slug;
		};

		const seedCreditsBenefit = async (meterSlug?: string) => {
			const slug = meterSlug ?? (await seedCreditsMeter());
			seq += 1;
			return kit.internalAdapter.createBenefit({
				type: BenefitType.CREDITS,
				name: `100 credits ${seq}`,
				slug: `race-credits-${Date.now()}-${seq}`,
				properties: { meter_slug: slug, units: 100 },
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

		const spendableCredits = async (customerId: string) => {
			const { rows } = await kit.pool.query<{ total: string }>(
				"select coalesce(sum(available), 0) as total from customer_meter_credit_balances where customer_id = $1",
				[stripPrefix(customerId)],
			);
			return Number(rows[0]?.total ?? 0);
		};

		const creditAdjustments = async (customerId: string) => {
			const { rows } = await kit.pool.query<{ amount: string; reason: string }>(
				"select amount, reason from customer_meter_credit_adjustments where customer_id = $1 order by created_at, id",
				[stripPrefix(customerId)],
			);
			return rows.map(({ amount, reason }) => ({
				amount: Number(amount),
				reason,
			}));
		};

		const openInvoice = async (customerId: string) =>
			(
				await kit.internalAdapter.createInvoice({
					currency: "KES",
					customer_id: customerId,
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
				})
			).id;

		const spendCredits = async (
			customerId: string,
			units: number,
			invoiceId?: string,
		) => {
			const { rows } = await kit.pool.query<{ meter_id: string }>(
				"select meter_id from customer_meter_credits where customer_id = $1",
				[stripPrefix(customerId)],
			);
			const invoice = invoiceId ?? (await openInvoice(customerId));
			return kit.internalAdapter.consumeMeterCredits(
				stripPrefix(customerId),
				rows[0]!.meter_id,
				stripPrefix(invoice),
				units,
				new Date(),
			);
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
				spendable: await spendableCredits(customer.id),
				liveKeys: await liveLicenseKeys(customer.id),
			}).toEqual({
				statuses: [BenefitGrantStatus.REVOKED, BenefitGrantStatus.REVOKED],
				credits: 100,
				spendable: 0,
				liveKeys: 0,
			});
		}, 30_000);

		test("a full refund after part of the pack was spent takes back only the unspent credits", async () => {
			const customer = await seedCustomer();
			const credits = await seedCreditsBenefit();
			const intent = await seedPaidIntent(customer.id);
			await grantBenefitsForPurchase(context, {
				customerId: customer.id,
				benefitIds: [credits.id],
				paymentIntentId: intent.id,
			});
			expect(await spendCredits(customer.id, 30)).toBe(30);

			await settleRefund(customer.id, intent.id, AMOUNT);

			expect(await spendableCredits(customer.id)).toBe(0);
			expect(await creditAdjustments(customer.id)).toEqual([
				{ amount: -70, reason: "benefit_grant_revoked" },
			]);
		}, 30_000);

		test("12 concurrent deliveries of one full-refund result take the pack back once", async () => {
			const customer = await seedCustomer();
			const credits = await seedCreditsBenefit();
			const intent = await seedPaidIntent(customer.id);
			await grantBenefitsForPurchase(context, {
				customerId: customer.id,
				benefitIds: [credits.id],
				paymentIntentId: intent.id,
			});
			const refund = await kit.internalAdapter.createRefund({
				payment_intent_id: intent.id,
				customer_id: customer.id,
				amount: AMOUNT,
				currency: Currency.KES,
				provider: PROVIDER,
			});
			await kit.internalAdapter.updateRefundStatusIfCurrent(
				refund.id,
				[RefundStatus.PENDING],
				{ status: RefundStatus.PROCESSING },
			);

			await Promise.allSettled(
				Array.from({ length: 12 }, () =>
					handleRefundResult(
						{
							refund_id: refund.id,
							provider: PROVIDER,
							provider_account_id: "600000",
							provider_event_id: `credits-reversal-${refund.id}`,
							provider_event_payload_hash: `credits-hash-${refund.id}`,
							result_code: 0,
							result_description: "Reversal accepted",
						},
						context,
						kit.internalAdapter,
						kit.adapter,
						DEFAULT_VERSION,
					),
				),
			);

			expect(await spendableCredits(customer.id)).toBe(0);
			expect(await creditAdjustments(customer.id)).toEqual([
				{ amount: -100, reason: "benefit_grant_revoked" },
			]);
		}, 60_000);

		test("a credits grant revoked for an unpaid subscription holds its unspent units again once paid", async () => {
			const customer = await seedCustomer();
			const credits = await seedCreditsBenefit();
			const { subscription } = await seedSubscription(customer.id, [
				credits.id,
			]);
			const scope = {
				customerId: customer.id,
				benefitIds: [credits.id],
				subscriptionId: subscription.id,
			};
			const unpaidThenPaid = async () => {
				await setSubscriptionStatus(subscription.id, SubscriptionStatus.UNPAID);
				await revokeBenefitsForScope(context, {
					customerId: customer.id,
					subscriptionId: subscription.id,
				});
				const afterRevoke = await spendableCredits(customer.id);
				await setSubscriptionStatus(subscription.id, SubscriptionStatus.ACTIVE);
				await grantBenefitsForPurchase(context, scope);
				return {
					afterRevoke,
					afterRegrant: await spendableCredits(customer.id),
				};
			};
			await grantBenefitsForPurchase(context, scope);
			expect(await spendCredits(customer.id, 30)).toBe(30);

			expect(await unpaidThenPaid()).toEqual({
				afterRevoke: 0,
				afterRegrant: 70,
			});
			expect(await unpaidThenPaid()).toEqual({
				afterRevoke: 0,
				afterRegrant: 70,
			});
			expect(await grantStatuses(customer.id)).toEqual([
				BenefitGrantStatus.GRANTED,
			]);
			expect(await creditAdjustments(customer.id)).toEqual([
				{ amount: -70, reason: "benefit_grant_revoked" },
				{ amount: 70, reason: "benefit_grant_restored" },
				{ amount: -70, reason: "benefit_grant_revoked" },
				{ amount: 70, reason: "benefit_grant_restored" },
			]);
		}, 30_000);

		const packsOnOneMeter = async () => {
			const customer = await seedCustomer();
			const meterSlug = await seedCreditsMeter();
			const subscriptionPack = await seedCreditsBenefit(meterSlug);
			const purchasePack = await seedCreditsBenefit(meterSlug);
			const { subscription } = await seedSubscription(customer.id, [
				subscriptionPack.id,
			]);
			const intent = await seedPaidIntent(customer.id);
			const subscriptionScope = {
				customerId: customer.id,
				benefitIds: [subscriptionPack.id],
				subscriptionId: subscription.id,
			};
			return {
				customer,
				intent,
				grantSubscriptionPack: () =>
					grantBenefitsForPurchase(context, subscriptionScope),
				grantPurchasePack: () =>
					grantBenefitsForPurchase(context, {
						customerId: customer.id,
						benefitIds: [purchasePack.id],
						paymentIntentId: intent.id,
					}),
				subscriptionUnpaid: async () => {
					await setSubscriptionStatus(
						subscription.id,
						SubscriptionStatus.UNPAID,
					);
					await revokeBenefitsForScope(context, {
						customerId: customer.id,
						subscriptionId: subscription.id,
					});
				},
				subscriptionPaid: async () => {
					await setSubscriptionStatus(
						subscription.id,
						SubscriptionStatus.ACTIVE,
					);
					await grantBenefitsForPurchase(context, subscriptionScope);
				},
				refundPurchasePack: () => settleRefund(customer.id, intent.id, AMOUNT),
				spend: async (units: number) => {
					const meter = await kit.internalAdapter.findMeterBySlug(meterSlug);
					const invoice = await kit.internalAdapter.createInvoice({
						currency: "KES",
						customer_id: customer.id,
						collection_method: CollectionMethod.SEND_INVOICE,
						days_until_due: 7,
					});
					expect(
						await kit.internalAdapter.consumeMeterCredits(
							stripPrefix(customer.id),
							stripPrefix(meter!.id),
							stripPrefix(invoice.id),
							units,
							new Date(),
						),
					).toBe(units);
					return invoice.id;
				},
				void: (invoiceId: string) => kit.internalAdapter.voidInvoice(invoiceId),
				balance: () => spendableCredits(customer.id),
			};
		};

		test.each([
			{ revoked: "purchase pack refunded", takes: 50, left: 100 },
			{ revoked: "subscription unpaid again", takes: 100, left: 50 },
		] as const)(
			"after a regranted older pack and a spent newer pack, $revoked takes $takes",
			async ({ revoked, takes, left }) => {
				const packs = await packsOnOneMeter();
				await packs.grantSubscriptionPack();
				await packs.grantPurchasePack();
				expect(await packs.balance()).toBe(200);
				await packs.subscriptionUnpaid();
				expect(await packs.balance()).toBe(100);
				await packs.spend(50);
				await packs.subscriptionPaid();
				expect(await packs.balance()).toBe(150);

				await (revoked === "purchase pack refunded"
					? packs.refundPurchasePack()
					: packs.subscriptionUnpaid());

				expect({
					balance: await packs.balance(),
					takenBack: (await creditAdjustments(packs.customer.id)).at(-1),
				}).toEqual({
					balance: left,
					takenBack: { amount: -takes, reason: "benefit_grant_revoked" },
				});
			},
			30_000,
		);

		const writeConsumptionTiedWithLastRevoke = async (
			customerId: string,
			units: number,
		) => {
			const customer = stripPrefix(customerId);
			const {
				rows: [revoke],
			} = await kit.pool.query<{ meter_id: string; created_at: string }>(
				"select meter_id, created_at::text as created_at from customer_meter_credit_adjustments where customer_id = $1 order by balance_sequence desc limit 1",
				[customer],
			);
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customerId,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			const invoiceId = stripPrefix(invoice.id);
			expect(
				await kit.internalAdapter.consumeMeterCredits(
					customer,
					revoke!.meter_id,
					invoiceId,
					units,
					new Date(),
				),
			).toBe(units);
			const tiedId = "00000000-0000-7000-8000-000000000000";
			await kit.pool.query(
				"insert into customer_meter_credit_consumptions (id, customer_id, meter_id, invoice_id, amount, balance_sequence, idempotency_key, created_at) select $1, customer_id, meter_id, invoice_id, amount, balance_sequence, 'tied-' || idempotency_key, $3::timestamptz from customer_meter_credit_consumptions where invoice_id = $2",
				[tiedId, invoiceId, revoke!.created_at],
			);
			await kit.unguardedQuery(
				["customer_meter_credit_allocations"],
				"update customer_meter_credit_allocations set consumption_id = $1 where consumption_id in (select id from customer_meter_credit_consumptions where invoice_id = $2 and id <> $1)",
				[tiedId, invoiceId],
			);
			await kit.unguardedQuery(
				["customer_meter_credit_consumptions"],
				"delete from customer_meter_credit_consumptions where invoice_id = $2 and id <> $1",
				[tiedId, invoiceId],
			);
		};

		test("a consumption written after a revoke in the same microsecond, with a lower id, is replayed after it", async () => {
			const packs = await packsOnOneMeter();
			await packs.grantSubscriptionPack();
			await packs.grantPurchasePack();
			await packs.subscriptionUnpaid();
			await writeConsumptionTiedWithLastRevoke(packs.customer.id, 50);
			expect(await packs.balance()).toBe(50);
			await packs.refundPurchasePack();
			expect(await packs.balance()).toBe(0);
			await packs.subscriptionPaid();
			expect(await packs.balance()).toBe(100);

			await packs.subscriptionUnpaid();

			expect(await packs.balance()).toBe(0);
		}, 30_000);

		test.each([
			{ spent: 100, refunded: "older", spendable: 100, takenBack: [] },
			{ spent: 30, refunded: "older", spendable: 100, takenBack: [-70] },
			{ spent: 30, refunded: "newer", spendable: 70, takenBack: [-100] },
			{ spent: 150, refunded: "older", spendable: 50, takenBack: [] },
			{ spent: 150, refunded: "newer", spendable: 0, takenBack: [-50] },
		] as const)(
			"with two packs on one meter and $spent spent, refunding the $refunded pack leaves $spendable",
			async ({ spent, refunded, spendable, takenBack }) => {
				const customer = await seedCustomer();
				const meterSlug = await seedCreditsMeter();
				const packs = {
					older: await seedCreditsBenefit(meterSlug),
					newer: await seedCreditsBenefit(meterSlug),
				};
				const intents = {
					older: await seedPaidIntent(customer.id),
					newer: await seedPaidIntent(customer.id),
				};
				for (const pack of ["older", "newer"] as const) {
					await grantBenefitsForPurchase(context, {
						customerId: customer.id,
						benefitIds: [packs[pack].id],
						paymentIntentId: intents[pack].id,
					});
				}
				expect(await spendCredits(customer.id, spent)).toBe(spent);

				await settleRefund(customer.id, intents[refunded].id, AMOUNT);

				expect({
					spendable: await spendableCredits(customer.id),
					takenBack: (await creditAdjustments(customer.id)).map(
						(adjustment) => adjustment.amount,
					),
				}).toEqual({ spendable, takenBack });
			},
			30_000,
		);

		test("voiding an invoice that spent a refunded pack's credits gives back nothing spendable", async () => {
			const customer = await seedCustomer();
			const credits = await seedCreditsBenefit();
			const intent = await seedPaidIntent(customer.id);
			await grantBenefitsForPurchase(context, {
				customerId: customer.id,
				benefitIds: [credits.id],
				paymentIntentId: intent.id,
			});
			const invoiceId = await openInvoice(customer.id);
			expect(await spendCredits(customer.id, 30, invoiceId)).toBe(30);
			await settleRefund(customer.id, intent.id, AMOUNT);

			await kit.internalAdapter.voidInvoice(invoiceId);

			expect(await spendableCredits(customer.id)).toBe(0);
			expect(await creditAdjustments(customer.id)).toEqual([
				{ amount: -70, reason: "benefit_grant_revoked" },
				{ amount: 30, reason: "invoice_voided" },
				{ amount: -30, reason: "benefit_grant_revoked" },
			]);
		}, 30_000);

		test("voiding an invoice that spent a refunded older pack and a live newer pack keeps only the newer pack", async () => {
			const customer = await seedCustomer();
			const meterSlug = await seedCreditsMeter();
			const older = await seedCreditsBenefit(meterSlug);
			const newer = await seedCreditsBenefit(meterSlug);
			const olderIntent = await seedPaidIntent(customer.id);
			const newerIntent = await seedPaidIntent(customer.id);
			await grantBenefitsForPurchase(context, {
				customerId: customer.id,
				benefitIds: [older.id],
				paymentIntentId: olderIntent.id,
			});
			await grantBenefitsForPurchase(context, {
				customerId: customer.id,
				benefitIds: [newer.id],
				paymentIntentId: newerIntent.id,
			});
			const invoiceId = await openInvoice(customer.id);
			expect(await spendCredits(customer.id, 150, invoiceId)).toBe(150);
			await settleRefund(customer.id, olderIntent.id, AMOUNT);

			await kit.internalAdapter.voidInvoice(invoiceId);

			expect(await spendableCredits(customer.id)).toBe(100);
		}, 30_000);

		test("a pack revoked for an unpaid subscription and then voided back holds all its units once paid", async () => {
			const customer = await seedCustomer();
			const credits = await seedCreditsBenefit();
			const { subscription } = await seedSubscription(customer.id, [
				credits.id,
			]);
			const scope = {
				customerId: customer.id,
				benefitIds: [credits.id],
				subscriptionId: subscription.id,
			};
			await grantBenefitsForPurchase(context, scope);
			const invoiceId = await openInvoice(customer.id);
			expect(await spendCredits(customer.id, 30, invoiceId)).toBe(30);
			await setSubscriptionStatus(subscription.id, SubscriptionStatus.UNPAID);
			await revokeBenefitsForScope(context, {
				customerId: customer.id,
				subscriptionId: subscription.id,
			});
			await kit.internalAdapter.voidInvoice(invoiceId);
			expect(await spendableCredits(customer.id)).toBe(0);

			await setSubscriptionStatus(subscription.id, SubscriptionStatus.ACTIVE);
			await grantBenefitsForPurchase(context, scope);

			expect(await spendableCredits(customer.id)).toBe(100);
		}, 30_000);

		test("voiding a refunded pack's invoice after a newer pack was spent leaves the newer pack's remainder", async () => {
			const packs = await packsOnOneMeter();
			await packs.grantPurchasePack();
			const x = await packs.spend(30);
			await packs.refundPurchasePack();
			expect(await packs.balance()).toBe(0);
			await packs.grantSubscriptionPack();
			await packs.spend(50);
			expect(await packs.balance()).toBe(50);

			await packs.void(x);

			expect(await packs.balance()).toBe(50);
		}, 30_000);

		test("two packs through invoices, voids, a revoke, a regrant and a refund keep each pack's remainder", async () => {
			const packs = await packsOnOneMeter();
			const balances: number[] = [];
			const step = async <T>(action: () => Promise<T>) => {
				await action();
				balances.push(await packs.balance());
			};

			await step(packs.grantSubscriptionPack);
			const x = await packs.spend(40);
			balances.push(await packs.balance());
			await step(packs.grantPurchasePack);
			await step(packs.subscriptionUnpaid);
			const y = await packs.spend(70);
			balances.push(await packs.balance());
			await step(() => packs.void(x));
			await step(packs.subscriptionPaid);
			const z = await packs.spend(110);
			balances.push(await packs.balance());
			await step(() => packs.void(y));
			await step(packs.refundPurchasePack);
			await step(() => packs.void(z));

			expect(balances).toEqual([
				100, 60, 160, 100, 30, 30, 130, 20, 90, 0, 100,
			]);
		}, 30_000);

		test("voiding the newest of 101 invoices on one meter gives its credits back", async () => {
			const packs = await packsOnOneMeter();
			await packs.grantSubscriptionPack();
			await packs.grantPurchasePack();
			let newest = "";
			for (let invoice = 0; invoice < 101; invoice += 1) {
				newest = await packs.spend(1);
			}
			expect(await packs.balance()).toBe(99);

			await packs.void(newest);

			expect(await packs.balance()).toBe(100);
		}, 120_000);

		test("a canceled subscription's credits pack leaves no spendable credits", async () => {
			const customer = await seedCustomer();
			const credits = await seedCreditsBenefit();
			const { subscription } = await seedSubscription(customer.id, [
				credits.id,
			]);
			await grantBenefitsForPurchase(context, {
				customerId: customer.id,
				benefitIds: [credits.id],
				subscriptionId: subscription.id,
			});
			expect(await spendableCredits(customer.id)).toBe(100);

			await setSubscriptionStatus(subscription.id, SubscriptionStatus.CANCELED);
			await revokeBenefitsForScope(context, {
				customerId: customer.id,
				subscriptionId: subscription.id,
			});

			expect(await spendableCredits(customer.id)).toBe(0);
		}, 30_000);

		const fullRefundResult = async (
			customerId: string,
			intentId: string,
			resultContext: PaymentContext = context,
		) => {
			const refund = await kit.internalAdapter.createRefund({
				payment_intent_id: intentId,
				customer_id: customerId,
				amount: AMOUNT,
				currency: Currency.KES,
				provider: PROVIDER,
			});
			await kit.internalAdapter.updateRefundStatusIfCurrent(
				refund.id,
				[RefundStatus.PENDING],
				{ status: RefundStatus.PROCESSING },
			);
			return () =>
				handleRefundResult(
					{
						refund_id: refund.id,
						provider: PROVIDER,
						provider_account_id: "600000",
						provider_event_id: `retry-reversal-${refund.id}`,
						provider_event_payload_hash: `retry-hash-${refund.id}`,
						result_code: 0,
						result_description: "Reversal accepted",
					},
					resultContext,
					kit.internalAdapter,
					kit.adapter,
					DEFAULT_VERSION,
				);
		};

		const grantPurchase = async () => {
			const customer = await seedCustomer();
			const license = await seedLicenseBenefit();
			const credits = await seedCreditsBenefit();
			const intent = await seedPaidIntent(customer.id);
			await grantBenefitsForPurchase(context, {
				customerId: customer.id,
				benefitIds: [license.id, credits.id],
				paymentIntentId: intent.id,
			});
			return { customer, intent };
		};

		const revokedState = async (customerId: string) => ({
			statuses: await grantStatuses(customerId),
			spendable: await spendableCredits(customerId),
			liveKeys: await liveLicenseKeys(customerId),
		});

		test("a full refund whose revocation crashed after commit is revoked when its result job runs again", async () => {
			const { customer, intent } = await grantPurchase();
			const runResultJob = await fullRefundResult(customer.id, intent.id);
			const lookup = vi
				.spyOn(kit.internalAdapter, "findBenefitGrantsByPaymentIntent")
				.mockRejectedValueOnce(new Error("connection terminated"));

			try {
				await expect(runResultJob()).rejects.toThrow("connection terminated");
				await runResultJob();
			} finally {
				lookup.mockRestore();
			}

			expect(await revokedState(customer.id)).toEqual({
				statuses: [BenefitGrantStatus.REVOKED, BenefitGrantStatus.REVOKED],
				spendable: 0,
				liveKeys: 0,
			});
		}, 30_000);

		test("a grant that fails to revoke fails the refund result job, and the retry revokes it", async () => {
			const { customer, intent } = await grantPurchase();
			const runResultJob = await fullRefundResult(customer.id, intent.id);
			const revokeKey = vi
				.spyOn(kit.internalAdapter, "revokeLicenseKeyForGrant")
				.mockRejectedValueOnce(new Error("lock timeout"));

			try {
				await expect(runResultJob()).rejects.toThrow("lock timeout");
				await runResultJob();
			} finally {
				revokeKey.mockRestore();
			}

			expect(await revokedState(customer.id)).toEqual({
				statuses: [BenefitGrantStatus.REVOKED, BenefitGrantStatus.REVOKED],
				spendable: 0,
				liveKeys: 0,
			});
		}, 30_000);

		test("an announcement that fails for one revoked grant still announces the others", async () => {
			const { customer, intent } = await grantPurchase();
			const announced: string[] = [];
			const revokeFailureDetailsSchema = z.object({
				operation: z.string().optional(),
				grantId: z.string().optional(),
			});
			const logged: Array<z.infer<typeof revokeFailureDetailsSchema>> = [];
			const announcingContext = partialFake<PaymentContext>({
				...context,
				plugins: [
					{
						id: "revoke-listener",
						plugin: {
							hooks: {
								onBenefitRevoked: (event) => {
									announced.push(event.benefitGrantId);
								},
							},
						},
						pluginContext: {},
					},
				],
				logger: {
					...context.logger,
					error: (_error, fields) => {
						const parsed = revokeFailureDetailsSchema.safeParse(
							fields?.details,
						);
						if (parsed.success) logged.push(parsed.data);
					},
				},
			});
			const runResultJob = await fullRefundResult(
				customer.id,
				intent.id,
				announcingContext,
			);
			const benefitLookup = vi
				.spyOn(kit.internalAdapter, "findBenefitById")
				.mockRejectedValueOnce(new Error("connection terminated"));

			try {
				await runResultJob();
			} finally {
				benefitLookup.mockRestore();
			}

			const grantIds = (
				await kit.internalAdapter.findBenefitGrantsByPaymentIntent(intent.id)
			).map((grant) => grant.id);
			const failed = logged.filter(
				(details) => details.operation === "benefit_revoke_announce_failed",
			);
			expect(announced).toHaveLength(1);
			expect(failed).toHaveLength(1);
			expect([...announced, failed[0]?.grantId].sort()).toEqual(
				[...grantIds].sort(),
			);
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

		test.each([
			[BenefitType.DISCORD, "discord"],
			[BenefitType.SLACK_CONNECT, "slack"],
			[BenefitType.GITHUB_REPOSITORY, "github"],
		] as const)(
			"a %s grant survives loss of the first plugin dispatch",
			async (type, id) => {
				const customer = await seedCustomer();
				const benefit = await kit.internalAdapter.createBenefit({
					type,
					name: "Access",
					slug: "access-" + id,
					properties: {},
				});
				const { subscription } = await seedSubscription(customer.id, [
					benefit.id,
				]);
				const scope = {
					customerId: customer.id,
					benefitIds: [benefit.id],
					subscriptionId: subscription.id,
				};
				const delivered: string[] = [];
				const pluginContext = (
					onGrant: (grantId: string) => void,
					onRevoke: (grantId: string) => void = () => {},
				) =>
					partialFake<PaymentContext>({
						plugins: [
							{
								id,
								plugin: {
									hooks: {
										onBenefitRevoked: async (event) =>
											onRevoke(event.benefitGrantId),
										onBenefitGranted: async (event) => {
											onGrant(event.benefitGrantId);
										},
									},
								},
								pluginContext: {},
							},
						],
					}).plugins;
				const first = { ...context, plugins: pluginContext(() => {}) };
				await grantBenefitsForPurchase(first, scope);
				const [grant] =
					await kit.internalAdapter.findGrantedBenefitGrantsForScope(
						customer.id,
						subscription.id,
					);
				if (!grant) throw new Error("grant was not committed");
				const rows = await kit.internalAdapter.findBenefitFulfillmentsByGrant(
					grant.id,
				);
				expect(rows).toMatchObject([
					{ status: BenefitFulfillmentStatus.PENDING, provider: type },
				]);
				await kit.pool.query(
					"update benefit_fulfillments set updated_at=now()-interval '1 hour' where benefit_grant_id=$1",
					[stripPrefix(grant.id)],
				);
				const restarted = {
					...context,
					plugins: pluginContext((grantId) => delivered.push(grantId)),
				};
				await handleBenefitFulfillmentSweep(
					restarted,
					kit.internalAdapter,
					partialFake<InternalQueues>({}),
					kit.adapter,
					DEFAULT_VERSION,
				);
				expect(delivered).toEqual([grant.id]);
				await kit.internalAdapter.updateBenefitFulfillmentStatusIfCurrent(
					rows[0]!.id,
					[BenefitFulfillmentStatus.PENDING],
					{
						status: BenefitFulfillmentStatus.DELIVERED,
						external_ref: "remote-1",
					},
				);
				await setSubscriptionStatus(subscription.id, SubscriptionStatus.UNPAID);
				await revokeBenefitsForScope(first, {
					customerId: customer.id,
					subscriptionId: subscription.id,
				});
				await kit.pool.query(
					"update benefit_fulfillments set updated_at=now()-interval '1 hour' where benefit_grant_id=$1",
					[stripPrefix(grant.id)],
				);
				const revoked: string[] = [];
				const recovery = {
					...context,
					plugins: pluginContext(
						() => {},
						(grantId) => revoked.push(grantId),
					),
				};
				await handleBenefitFulfillmentSweep(
					recovery,
					kit.internalAdapter,
					partialFake<InternalQueues>({}),
					kit.adapter,
					DEFAULT_VERSION,
				);
				expect(revoked).toEqual(
					type === BenefitType.SLACK_CONNECT ? [] : [grant.id],
				);
				const [receipt] =
					await kit.internalAdapter.findBenefitFulfillmentsByGrant(grant.id);
				expect(receipt?.status).toBe(
					type === BenefitType.SLACK_CONNECT
						? "REVOCATION_REQUIRED"
						: "PENDING",
				);
			},
		);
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

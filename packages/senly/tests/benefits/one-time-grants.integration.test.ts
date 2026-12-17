import {
	BenefitGrantStatus,
	BenefitType,
	Currency,
	LicenseKeyStatus,
	PaymentIntentStatus,
	RefundStatus,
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

import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import { runWithTransaction } from "@/core/context";
import { stripPrefix } from "@/core/db/utils";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import { paymentCapturedPosting } from "@/core/ledger/postings";
import { handleRefundResult } from "@/core/queue/workers/refunds";
import { meterCreateSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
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
	"one-time purchase benefit grants (real PostgreSQL)",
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
				email: `buyer-${Date.now()}-${seq}@example.com`,
				first_name: "Wanjiru",
				phone_number: "+254700000002",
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

		const seedCreditsBenefit = async () => {
			seq += 1;
			const meter = await kit.internalAdapter.createMeter(
				meterCreateSchema.parse({
					name: `API calls ${seq}`,
					slug: `api_calls_${Date.now()}_${seq}`,
					event_name: `api.call.${seq}`,
					aggregation: UsageAggregation.SUM,
					aggregation_property: "quantity",
					active: true,
				}),
			);
			return kit.internalAdapter.createBenefit({
				type: BenefitType.CREDITS,
				name: `100 credits ${seq}`,
				slug: `credits-pack-${Date.now()}-${seq}`,
				properties: { meter_slug: meter.slug, units: 100 },
			});
		};

		const seedLicenseBenefit = () => {
			seq += 1;
			return kit.internalAdapter.createBenefit({
				type: BenefitType.LICENSE_KEYS,
				name: `License ${seq}`,
				slug: `license-${Date.now()}-${seq}`,
				properties: {},
			});
		};

		const creditedUnits = async (customerId: string) => {
			const { rows } = await kit.pool.query<{ total: string }>(
				"select coalesce(sum(amount), 0) as total from customer_meter_credits where customer_id = $1",
				[stripPrefix(customerId)],
			);
			return Number(rows[0]?.total ?? 0);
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
					provider_event_id: `reversal-${Date.now()}-${seq}`,
					provider_event_payload_hash: `hash-${seq}`,
					result_code: 0,
					result_description: "Reversal accepted",
				},
				context,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
			);
			const settled = await kit.internalAdapter.findRefundById(refund.id);
			expect(settled?.status).toBe(RefundStatus.SUCCEEDED);
		};

		const revokedEventCount = async (grantId: string) => {
			const { rows } = await kit.pool.query(
				"select id from events where type = 'benefit_grant.revoked' and object_id = $1",
				[stripPrefix(grantId)],
			);
			return rows.length;
		};

		test("a second paid one-time purchase of a credits pack grants credits", async () => {
			const customer = await seedCustomer();
			const benefit = await seedCreditsBenefit();
			const first = await seedPaidIntent(customer.id);
			const second = await seedPaidIntent(customer.id);

			for (const paymentIntentId of [first.id, second.id, second.id]) {
				await grantBenefitsForPurchase(context, {
					customerId: customer.id,
					benefitIds: [benefit.id],
					paymentIntentId,
				});
			}

			expect(await creditedUnits(customer.id)).toBe(200);
			const grants = await Promise.all(
				[first.id, second.id].map((id) =>
					kit.internalAdapter.findBenefitGrantsByPaymentIntent(id),
				),
			);
			expect(grants.map((list) => list.map((grant) => grant.status))).toEqual([
				[BenefitGrantStatus.GRANTED],
				[BenefitGrantStatus.GRANTED],
			]);
		});

		test("a full refund of a one-time purchase revokes its benefits", async () => {
			const customer = await seedCustomer();
			const license = await seedLicenseBenefit();
			const credits = await seedCreditsBenefit();
			const intent = await seedPaidIntent(customer.id);
			await grantBenefitsForPurchase(context, {
				customerId: customer.id,
				benefitIds: [license.id, credits.id],
				paymentIntentId: intent.id,
			});

			await settleRefund(customer.id, intent.id, AMOUNT / 2);
			const afterPartial =
				await kit.internalAdapter.findBenefitGrantsByPaymentIntent(intent.id);
			expect(afterPartial.map((grant) => grant.status)).toEqual([
				BenefitGrantStatus.GRANTED,
				BenefitGrantStatus.GRANTED,
			]);

			await settleRefund(customer.id, intent.id, AMOUNT / 2);
			const grants = await kit.internalAdapter.findBenefitGrantsByPaymentIntent(
				intent.id,
			);
			expect(grants.map((grant) => grant.status)).toEqual([
				BenefitGrantStatus.REVOKED,
				BenefitGrantStatus.REVOKED,
			]);
			const licenseGrant = grants.find(
				(grant) => grant.benefit_id === license.id,
			);
			expect(licenseGrant).toBeDefined();
			const keys = await kit.internalAdapter.findLicenseKeysByGrant(
				licenseGrant?.id ?? "",
			);
			expect(keys.map((key) => key.status)).toEqual([LicenseKeyStatus.REVOKED]);
			for (const grant of grants) {
				expect(await revokedEventCount(grant.id)).toBe(1);
			}
		});

		test("a full refund of one purchase keeps the benefits of another purchase", async () => {
			const customer = await seedCustomer();
			const credits = await seedCreditsBenefit();
			const refunded = await seedPaidIntent(customer.id);
			const kept = await seedPaidIntent(customer.id);
			for (const paymentIntentId of [refunded.id, kept.id]) {
				await grantBenefitsForPurchase(context, {
					customerId: customer.id,
					benefitIds: [credits.id],
					paymentIntentId,
				});
			}

			await settleRefund(customer.id, refunded.id, AMOUNT);

			const [refundedGrants, keptGrants] = await Promise.all(
				[refunded.id, kept.id].map((id) =>
					kit.internalAdapter.findBenefitGrantsByPaymentIntent(id),
				),
			);
			expect(refundedGrants).toBeDefined();
			expect(keptGrants).toBeDefined();
			expect(refundedGrants?.map((grant) => grant.status)).toEqual([
				BenefitGrantStatus.REVOKED,
			]);
			expect(keptGrants?.map((grant) => grant.status)).toEqual([
				BenefitGrantStatus.GRANTED,
			]);
		});
	},
);

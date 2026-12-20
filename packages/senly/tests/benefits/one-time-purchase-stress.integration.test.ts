import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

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
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createRefund, processRefund } from "@/core/api/routes/refunds/index";
import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import { paymentCapturedPosting } from "@/core/ledger/postings";
import { quantizeToShillingMinorUnits } from "@/core/providers/daraja/money-scale";
import {
	handleRefundInitiation,
	handleRefundResult,
} from "@/core/queue/workers/refunds";
import { meterCreateSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	createPassThroughBreakers,
	stubDarajaReversal,
	testDarajaAdapterFor,
} from "@/test-support/daraja";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { KES_MPESA } from "@/test-support/ledger-network";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const paymentRegistry = createTestPaymentRegistry();

type RefundCreateBody = {
	payment_intent_id: string;
	amount?: number;
};

const skip = integrationUnavailableReason();
const PROVIDER = "DARAJA";
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

const mulberry32 = (seed: number) => {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
};

describe.skipIf(skip !== null)(
	"one-time purchases under stress (real PostgreSQL)",
	() => {
		setDefaultTimeout(120_000);
		let kit: TestDatabase;
		let context: PaymentContext;
		const reversals = new Map<string, number[]>();

		beforeAll(async () => {
			stubDarajaCollectEnv();
			vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
			kit = await createTestDatabase();
			context = partialFake<PaymentContext & { requestId: string }>({
				options: {
					version: DEFAULT_VERSION,
					redis: { get: async () => null, set: async () => {} },
				},
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: {
					payment: { add: async (name: string) => ({ id: name }) },
				},
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "one-time-stress",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
				paymentRegistry,
			});
		}, 120_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			reversals.clear();
			stubDarajaReversal(paymentRegistry, async (input) => {
				const sent = reversals.get(input.transaction_id) ?? [];
				sent.push(input.amount);
				reversals.set(input.transaction_id, sent);
				return {
					OriginatorConversationID: `oc_${randomUUID()}`,
					ConversationID: `c_${randomUUID()}`,
					ResponseCode: "0",
					ResponseDescription: "Accept the service request successfully.",
				};
			});
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		let phoneSeq = 0;
		const seedCustomer = () => {
			phoneSeq += 1;
			return kit.internalAdapter.createCustomer({
				email: `buyer-${randomUUID()}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+2547${String(10_000_000 + phoneSeq).slice(-8)}`,
			});
		};

		const seedCreditsBenefit = async () => {
			const suffix = randomUUID().slice(0, 8);
			const meter = await kit.internalAdapter.createMeter(
				meterCreateSchema.parse({
					name: `API calls ${suffix}`,
					slug: `api_calls_${suffix}`,
					event_name: `api.call.${suffix}`,
					aggregation: UsageAggregation.SUM,
					aggregation_property: "quantity",
					active: true,
				}),
			);
			return kit.internalAdapter.createBenefit({
				type: BenefitType.CREDITS,
				name: `100 credits ${suffix}`,
				slug: `credits-${suffix}`,
				properties: { meter_slug: meter.slug, units: 100 },
			});
		};

		const seedLicenseBenefit = () => {
			const suffix = randomUUID().slice(0, 8);
			return kit.internalAdapter.createBenefit({
				type: BenefitType.LICENSE_KEYS,
				name: `License ${suffix}`,
				slug: `license-${suffix}`,
				properties: {},
			});
		};

		const seedPaidIntent = async (
			customerId: string,
			amount: number,
			tax = 0,
		) => {
			const intent = await kit.internalAdapter.createPaymentIntent(
				{
					amount,
					currency: Currency.KES,
					phone_number: "+254700000002",
					customer_id: customerId,
					provider: PROVIDER,
				},
				{ receivedPayment: true },
			);
			const providerTransactionId = `MPESA_${randomUUID().slice(0, 12)}`;
			const succeeded =
				await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
					intent.id,
					[PaymentIntentStatus.REQUIRES_CONFIRMATION],
					{
						status: PaymentIntentStatus.SUCCEEDED,
						provider_transaction_id: providerTransactionId,
						completed_at: new Date(),
					},
				);
			expect(succeeded).toBeTruthy();
			await postLedgerGroup(
				kit.adapter,
				paymentCapturedPosting({
					...KES_MPESA,
					amount,
					tax,
					settlementExcess: quantizeToShillingMinorUnits(amount) - amount,
					sourceId: intent.id,
				}),
			);
			return { ...intent, providerTransactionId };
		};

		const createRefundViaApi = async (body: RefundCreateBody) => {
			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			const endpoint = createRefund(rateLimiters) as DirectEndpoint;
			// SAFETY: passing asResponse: true makes the direct endpoint return a Response.
			const response = (await endpoint({
				body,
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
					headers: { "idempotency-key": randomUUID() },
				}),
				asResponse: true,
			})) as Response;
			expect(response.status).toBe(201);
			// SAFETY: a 201 refund response body contains id and amount.
			return (await response.json()) as { id: string; amount: number };
		};

		const processRefundViaApi = async (refundId: string) => {
			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			const endpoint = processRefund(rateLimiters) as DirectEndpoint;
			// SAFETY: passing asResponse: true makes the direct endpoint return a Response.
			const response = (await endpoint({
				body: {},
				params: { id: refundId },
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
				}),
				asResponse: true,
			})) as Response;
			expect(response.status).toBe(200);
		};

		const reversalResult = (refundId: string, resultCode: number) =>
			handleRefundResult(
				{
					refund_id: refundId,
					provider: PROVIDER,
					provider_account_id: "600000",
					provider_event_id: `reversal-${randomUUID()}`,
					provider_event_payload_hash: `hash-${randomUUID()}`,
					result_code: resultCode,
					result_description: resultCode === 0 ? "accepted" : "declined",
				},
				context,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
			);

		const confirmReversalFailed = (refundId: string) =>
			handleRefundResult(
				{
					refund_id: refundId,
					provider: PROVIDER,
					provider_account_id: "600000",
					provider_event_id: `reversal-status-${randomUUID()}`,
					provider_event_payload_hash: `hash-${randomUUID()}`,
					result_code: "Declined",
					result_description: "declined",
				},
				context,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
			);

		const initiate = (refundId: string) =>
			handleRefundInitiation(
				{
					refund_id: refundId,
					provider: PROVIDER,
					provider_account_id: "600000",
				},
				context,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
				createPassThroughBreakers(),
				testDarajaAdapterFor({}),
			);

		const refundThroughProvider = async (
			paymentIntentId: string,
			amount?: number,
			{ failFirst = false } = {},
		) => {
			const refundBody: RefundCreateBody = {
				payment_intent_id: paymentIntentId,
			};
			if (amount !== undefined) refundBody.amount = amount;
			const refund = await createRefundViaApi(refundBody);
			await processRefundViaApi(refund.id);
			await initiate(refund.id);
			if (failFirst) {
				await reversalResult(refund.id, 1);
				await confirmReversalFailed(refund.id);
				const attempt = (
					await kit.internalAdapter.findLatestPaymentAttempts([paymentIntentId])
				).get(paymentIntentId);
				reversals.get(attempt?.provider_reference ?? "")?.pop();
				await processRefundViaApi(refund.id);
				await initiate(refund.id);
			}
			await reversalResult(refund.id, 0);
			const settled = await kit.internalAdapter.findRefundById(refund.id);
			expect(settled?.status).toBe(RefundStatus.SUCCEEDED);
			return refund.amount;
		};

		const accountBalances = async () => {
			const { rows } = await kit.pool.query<{
				account: string;
				balance: string;
			}>(
				`select account,
				        sum(case when direction = 'DEBIT' then amount else -amount end)::text as balance
				   from ledger_entries
				  group by account`,
			);
			return new Map(rows.map((row) => [row.account, Number(row.balance)]));
		};

		const grantedLicenseKeys = async (customerId: string) => {
			const { rows } = await kit.pool.query<{ key: string }>(
				"select key from license_keys where customer_id = $1 and status = $2",
				[stripPrefix(customerId), LicenseKeyStatus.GRANTED],
			);
			return rows.map((row) => row.key);
		};

		const creditedUnits = async (customerId: string) => {
			const { rows } = await kit.pool.query<{ total: string }>(
				"select coalesce(sum(amount), 0)::text as total from customer_meter_credits where customer_id = $1",
				[stripPrefix(customerId)],
			);
			return Number(rows[0]?.total ?? 0);
		};

		test("refunding one of two paid license purchases keeps a license for the other", async () => {
			const customer = await seedCustomer();
			const license = await seedLicenseBenefit();
			const first = await seedPaidIntent(customer.id, 5_000);
			const second = await seedPaidIntent(customer.id, 5_000);
			for (const paymentIntentId of [first.id, second.id]) {
				await grantBenefitsForPurchase(context, {
					customerId: customer.id,
					benefitIds: [license.id],
					paymentIntentId,
				});
			}

			await refundThroughProvider(first.id);

			expect(await grantedLicenseKeys(customer.id)).toHaveLength(1);
			const kept = await kit.internalAdapter.findBenefitGrantsByPaymentIntent(
				second.id,
			);
			expect(kept.map((grant) => grant.status)).toEqual([
				BenefitGrantStatus.GRANTED,
			]);
		});

		test("a license bought again after a full refund is revoked when the new purchase is refunded", async () => {
			const customer = await seedCustomer();
			const license = await seedLicenseBenefit();
			const first = await seedPaidIntent(customer.id, 5_000);
			await grantBenefitsForPurchase(context, {
				customerId: customer.id,
				benefitIds: [license.id],
				paymentIntentId: first.id,
			});
			await refundThroughProvider(first.id);
			expect(await grantedLicenseKeys(customer.id)).toHaveLength(0);

			const second = await seedPaidIntent(customer.id, 5_000);
			await grantBenefitsForPurchase(context, {
				customerId: customer.id,
				benefitIds: [license.id],
				paymentIntentId: second.id,
			});
			expect(await grantedLicenseKeys(customer.id)).toHaveLength(1);

			await refundThroughProvider(second.id);

			expect(await grantedLicenseKeys(customer.id)).toHaveLength(0);
		});

		test("a full refund of a sub-shilling capture takes the rounded-up shilling out of PROVIDER_CLEARING", async () => {
			const customer = await seedCustomer();
			const intent = await seedPaidIntent(customer.id, 11_658, 1_608);

			await refundThroughProvider(intent.id, 5_000);
			await refundThroughProvider(intent.id);

			const sent = reversals.get(intent.providerTransactionId) ?? [];
			expect(sent).toEqual([5_000, 6_700]);
			const balances = await accountBalances();
			expect({
				clearing: balances.get("PROVIDER_CLEARING") ?? 0,
				credits: balances.get("CREDITS_LIABILITY") ?? 0,
				vat: balances.get("VAT_PAYABLE") ?? 0,
				revenue: balances.get("REVENUE") ?? 0,
			}).toEqual({ clearing: 0, credits: 0, vat: 0, revenue: 0 });
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});

		test("40 customers buying at once, each grant replayed 3 times, get one unique key and one credit pack per purchase", async () => {
			const license = await seedLicenseBenefit();
			const credits = await seedCreditsBenefit();
			const purchases = await Promise.all(
				Array.from({ length: 40 }, async () => {
					const customer = await seedCustomer();
					const intent = await seedPaidIntent(customer.id, 2_500);
					return { customer, intent };
				}),
			);

			await Promise.all(
				purchases.flatMap(({ customer, intent }) =>
					Array.from({ length: 3 }, () =>
						grantBenefitsForPurchase(context, {
							customerId: customer.id,
							benefitIds: [license.id, credits.id],
							paymentIntentId: intent.id,
						}),
					),
				),
			);

			const keys = (
				await Promise.all(
					purchases.map(({ customer }) => grantedLicenseKeys(customer.id)),
				)
			).flat();
			expect(keys).toHaveLength(40);
			expect(new Set(keys).size).toBe(40);
			const units = await Promise.all(
				purchases.map(({ customer }) => creditedUnits(customer.id)),
			);
			expect(units.every((total) => total === 100)).toBe(true);

			const refunded = purchases.filter((_, index) => index % 2 === 0);
			await Promise.all(
				refunded.map(({ intent }) => refundThroughProvider(intent.id)),
			);
			const remaining = (
				await Promise.all(
					purchases.map(({ customer }) => grantedLicenseKeys(customer.id)),
				)
			).map((list) => list.length);
			expect(remaining).toEqual(
				purchases.map((_, index) => (index % 2 === 0 ? 0 : 1)),
			);
		});

		test("seeded random repeat purchases and refund sequences keep money, ledger and grants consistent", async () => {
			const random = mulberry32(20_261_011);
			const pick = (min: number, max: number) =>
				min + Math.floor(random() * (max - min + 1));
			const customer = await seedCustomer();
			const license = await seedLicenseBenefit();
			const credits = await seedCreditsBenefit();

			const purchases: Array<{
				id: string;
				providerTransactionId: string;
				amount: number;
				refunded: number;
			}> = [];
			for (let index = 0; index < 16; index += 1) {
				const net = pick(100, 250_000);
				const tax = Math.floor((net * 16) / 100);
				const intent = await seedPaidIntent(customer.id, net + tax, tax);
				await grantBenefitsForPurchase(context, {
					customerId: customer.id,
					benefitIds: [license.id, credits.id],
					paymentIntentId: intent.id,
				});
				purchases.push({
					id: intent.id,
					providerTransactionId: intent.providerTransactionId,
					amount: net + tax,
					refunded: 0,
				});
			}

			for (const purchase of purchases) {
				const plan = pick(0, 3);
				if (plan === 1) {
					purchase.refunded += await refundThroughProvider(
						purchase.id,
						undefined,
						{ failFirst: random() < 0.3 },
					);
				} else if (plan >= 2) {
					const steps = pick(1, 3);
					for (let step = 0; step < steps; step += 1) {
						const left = purchase.amount - purchase.refunded;
						const wholeLeft = Math.floor(left / 100);
						if (wholeLeft < 1) break;
						const shillings = pick(1, Math.max(1, Math.floor(wholeLeft / 2)));
						purchase.refunded += await refundThroughProvider(
							purchase.id,
							shillings * 100,
							{ failFirst: random() < 0.2 },
						);
					}
					if (plan === 3 && purchase.refunded < purchase.amount) {
						purchase.refunded += await refundThroughProvider(purchase.id);
					}
				}
			}

			let collected = 0;
			let reversed = 0;
			for (const purchase of purchases) {
				const fully = purchase.refunded === purchase.amount;
				const cash = (
					reversals.get(purchase.providerTransactionId) ?? []
				).reduce((sum, amount) => sum + amount, 0);
				const quantized = quantizeToShillingMinorUnits(purchase.amount);
				expect(purchase.refunded).toBeLessThanOrEqual(purchase.amount);
				expect(cash).toBeLessThanOrEqual(quantized);
				expect(cash === quantized).toBe(fully);
				collected += quantized;
				reversed += cash;
				const grants =
					await kit.internalAdapter.findBenefitGrantsByPaymentIntent(
						purchase.id,
					);
				expect(grants.map((grant) => grant.status)).toEqual(
					grants.map(() =>
						fully ? BenefitGrantStatus.REVOKED : BenefitGrantStatus.GRANTED,
					),
				);
				expect(grants).toHaveLength(2);
			}

			const live = purchases.filter(
				(purchase) => purchase.refunded < purchase.amount,
			);
			expect(await grantedLicenseKeys(customer.id)).toHaveLength(live.length);
			expect(await creditedUnits(customer.id)).toBe(100 * purchases.length);

			const balances = await accountBalances();
			expect(balances.get("PROVIDER_CLEARING") ?? 0).toBe(collected - reversed);
			expect(
				-(balances.get("REVENUE") ?? 0) - (balances.get("VAT_PAYABLE") ?? 0),
			).toBe(
				purchases.reduce(
					(sum, purchase) => sum + purchase.amount - purchase.refunded,
					0,
				),
			);
			const { rows: vatLegs } = await kit.pool.query<{
				source_id: string;
				direction: string;
				amount: string;
			}>(
				"select source_id, direction, amount::text from ledger_entries where account = 'VAT_PAYABLE'",
			);
			for (const purchase of purchases) {
				const sources = new Set([
					stripPrefix(purchase.id),
					...(
						await kit.internalAdapter.findRefundsByPaymentIntent(purchase.id)
					).map((refund) => stripPrefix(refund.id)),
				]);
				const vatLeft = vatLegs
					.filter((leg) => sources.has(stripPrefix(leg.source_id)))
					.reduce(
						(sum, leg) =>
							sum + (leg.direction === "CREDIT" ? 1 : -1) * Number(leg.amount),
						0,
					);
				expect(vatLeft).toBeGreaterThanOrEqual(0);
				if (purchase.refunded === purchase.amount) expect(vatLeft).toBe(0);
			}
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});
	},
);

import {
	BenefitGrantStatus,
	BenefitType,
	CheckoutSessionMode,
	CheckoutSessionStatus,
	Currency,
	Price,
	Product,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	setDefaultTimeout,
} from "vitest";

import { readCheckoutEntitledBenefits } from "@/core/checkout/entitled-benefits";
import { stripPrefix } from "@/core/db/utils";
import { createQueues } from "@/core/queue/queues/queue.config";
import { handlePaymentCallbackDurable } from "@/core/queue/workers/payments";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type {
	InternalAdapter,
	PaymentContext,
	PaymentRequestContext,
} from "@/core/types/context";
import type {
	InternalQueues,
	PaymentCallbackJobData,
} from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const skip = integrationUnavailableReason();

const silentLogger = partialFake<PaymentContext["logger"]>({
	info: () => {},
	warn: () => {},
	error: () => {},
});

describe.skipIf(skip !== null)(
	"benefits granted when a checkout payment callback is replayed (real PostgreSQL + Redis)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let seq = 0;

		const contextWith = (internalAdapter: InternalAdapter): PaymentContext =>
			partialFake<PaymentRequestContext>({
				options: partialFake<PaymentContext["options"]>({
					version: DEFAULT_VERSION,
				}),
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter,
				internalQueues: queues,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "benefit-replay-test",
				plugins: [],
				pluginEvents: {},
				logger: silentLogger,
			});

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-benefit-replay-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
		}, 120_000);

		afterAll(async () => {
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			await queues.payment.obliterate({ force: true });
		}, 60_000);

		const attachBenefit = async (productId: string, label: string) => {
			seq += 1;
			const benefit = await kit.internalAdapter.createBenefit({
				type: BenefitType.CUSTOM,
				name: `Perk ${label} ${seq}`,
				slug: `perk-${label}-${Date.now()}-${seq}`,
				properties: {},
			});
			await kit.internalAdapter.attachProductBenefit(productId, benefit.id);
			return benefit.id;
		};

		const seedPurchase = async (benefitLabels: string[]) => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `replay-${Date.now()}-${seq}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Pack ${Date.now()}-${seq}`,
					type: Product.SERVICE,
				}),
			);
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 1_000,
					currency: Currency.KES,
					type: Price.ONE_TIME,
				}),
			);
			const benefitIds: string[] = [];
			for (const label of benefitLabels) {
				benefitIds.push(await attachBenefit(product.id, label));
			}
			const session = await kit.internalAdapter.createCheckoutSession({
				currency: "KES",
				mode: CheckoutSessionMode.PAYMENT,
				customer_id: stripPrefix(customer.id),
				customer_email: customer.email,
				success_url: "/billing/success",
				cancel_url: "/billing/cancel",
				line_items: [{ price_id: stripPrefix(price.id), quantity: 1 }],
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 1_000,
				currency: Currency.KES,
				phone_number: customer.phone_number ?? "+254700000000",
				customer_id: stripPrefix(customer.id),
				provider: "DARAJA",
				metadata: { checkout_session_id: session.id },
			});
			await kit.internalAdapter.updateCheckoutSession(stripPrefix(session.id), {
				payment_intent_id: stripPrefix(intent.id),
			});
			await kit.pool.query(
				"update payment_intents set status = 'PROCESSING' where id = $1",
				[stripPrefix(intent.id)],
			);
			return {
				productId: product.id,
				benefitIds,
				sessionId: stripPrefix(session.id),
				intentId: stripPrefix(intent.id),
			};
		};

		const success = (
			intentId: string,
			eventId = `EVT_${intentId}`,
		): PaymentCallbackJobData => ({
			provider: "DARAJA",
			provider_account_id: "600000",
			payment_intent_id: intentId,
			provider_transaction_id: `ws_CO_${intentId}`,
			provider_event_id: eventId,
			provider_event_payload_hash: `hash_${eventId}`,
			result_code: 0,
			result_description: "The service request is processed successfully.",
			amount: 1_000,
		});

		const callback = (
			data: PaymentCallbackJobData,
			internalAdapter: InternalAdapter = kit.internalAdapter,
		) =>
			handlePaymentCallbackDurable(
				data,
				contextWith(internalAdapter),
				internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
			);

		const grantsFor = (intentId: string) =>
			kit.internalAdapter.findBenefitGrantsByPaymentIntent(intentId);

		const entitledFor = async (sessionId: string) =>
			readCheckoutEntitledBenefits(
				await kit.internalAdapter.findCheckoutSessionInternalMetadata(
					sessionId,
				),
			);

		test("a replay grants nothing for a benefit attached to the product after the purchase", async () => {
			const { productId, sessionId, intentId } = await seedPurchase([]);
			await callback(success(intentId));
			expect(
				(await kit.internalAdapter.findCheckoutSessionById(sessionId))?.status,
			).toBe(CheckoutSessionStatus.COMPLETE);
			expect(await entitledFor(sessionId)).toEqual([]);

			await attachBenefit(productId, "late");
			await callback(success(intentId, `EVT_replay_${intentId}`));
			await callback(success(intentId));

			expect(await grantsFor(intentId)).toEqual([]);
		});

		test("a replay grants only the benefits the purchase was entitled to, not ones attached later", async () => {
			const { productId, benefitIds, sessionId, intentId } = await seedPurchase(
				["first", "second"],
			);
			await callback(success(intentId));
			const lateBenefitId = await attachBenefit(productId, "late");

			await callback(success(intentId, `EVT_replay_${intentId}`));

			expect([...(await entitledFor(sessionId))].sort()).toEqual(
				[...benefitIds].sort(),
			);
			const grants = await grantsFor(intentId);
			expect(grants.map((grant) => grant.benefit_id).sort()).toEqual(
				[...benefitIds].sort(),
			);
			expect(grants.map((grant) => grant.benefit_id)).not.toContain(
				lateBenefitId,
			);
			for (const grant of grants) {
				expect(grant.status).toBe(BenefitGrantStatus.GRANTED);
			}
		});

		test("a replay after a crash between completing the session and granting grants the purchased benefits", async () => {
			const { productId, benefitIds, sessionId, intentId } = await seedPurchase(
				["first", "second"],
			);
			const crashing: InternalAdapter = {
				...kit.internalAdapter,
				findBenefitById: () =>
					Promise.reject(new Error("process died before the grant")),
			};

			await expect(callback(success(intentId), crashing)).rejects.toThrow(
				"process died before the grant",
			);
			expect(
				(await kit.internalAdapter.findCheckoutSessionById(sessionId))?.status,
			).toBe(CheckoutSessionStatus.COMPLETE);
			expect(await grantsFor(intentId)).toEqual([]);

			const lateBenefitId = await attachBenefit(productId, "late");
			await callback(success(intentId, `EVT_replay_${intentId}`));

			const grants = await grantsFor(intentId);
			expect(grants.map((grant) => grant.benefit_id).sort()).toEqual(
				[...benefitIds].sort(),
			);
			expect(grants.map((grant) => grant.benefit_id)).not.toContain(
				lateBenefitId,
			);
			for (const grant of grants) {
				expect(grant.status).toBe(BenefitGrantStatus.GRANTED);
			}
		});
	},
);

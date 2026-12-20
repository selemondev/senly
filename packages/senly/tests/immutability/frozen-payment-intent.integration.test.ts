import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { generateTriggers } from "@senly/schema/engine";
import {
	BenefitGrantStatus,
	BenefitType,
	Currency,
	PaymentIntentStatus,
	RefundStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createRefund, processRefund } from "@/core/api/routes/refunds/index";
import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import { senlySchema } from "@/core/db/schema";
import { handleRefundResult } from "@/core/queue/workers/refunds";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type {
	DirectEndpoint,
	DirectEndpointInput,
} from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const AMOUNT = 10_000;
const PROVIDER = "DARAJA";
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

type RefundBody = { id: string; status: string };

const callRefundEndpoint = async (
	endpoint: DirectEndpoint,
	input: DirectEndpointInput,
): Promise<RefundBody> => {
	const response = await endpoint(input);
	if (!(response instanceof Response)) {
		throw new Error("expected a Response from refund endpoint");
	}
	// SAFETY: refund create/process routes return a JSON body with id and status.
	return (await response.json()) as RefundBody;
};

describe.skipIf(skip !== null)(
	"a succeeded payment intent under the freeze trigger (real PostgreSQL)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let context: PaymentContext;
		const enqueuedJobs: string[] = [];

		beforeAll(async () => {
			stubDarajaCollectEnv();
			vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
			kit = await createTestDatabase();
			await kit.pool.query(
				generateTriggers({ dialect: "postgres", schema: senlySchema }).sql.join(
					"\n",
				),
			);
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
				paymentRegistry: createTestPaymentRegistry(),
				internalQueues: {
					payment: {
						add: async (name: string) => {
							enqueuedJobs.push(name);
							return { id: name };
						},
					},
				},
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "frozen-intent-test",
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
			vi.unstubAllEnvs();
			await kit?.teardown();
		});

		let seq = 0;
		const seedSucceededIntent = async () => {
			seq += 1;
			const phone = `+2547000000${String(seq).padStart(2, "0")}`;
			const customer = await kit.internalAdapter.createCustomer({
				email: `frozen-${randomUUID()}@example.com`,
				first_name: "Akinyi",
				phone_number: phone,
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: AMOUNT,
				currency: Currency.KES,
				phone_number: phone,
				customer_id: customer.id,
				provider: PROVIDER,
			});
			const succeeded =
				await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
					intent.id,
					[PaymentIntentStatus.REQUIRES_CONFIRMATION],
					{
						status: PaymentIntentStatus.SUCCEEDED,
						provider_transaction_id: `MPESA_${randomUUID().slice(0, 8)}`,
						completed_at: new Date(),
					},
				);
			expect(succeeded?.status).toBe(PaymentIntentStatus.SUCCEEDED);
			return { customer, intent };
		};

		const grantLicense = async (
			customerId: string,
			paymentIntentId: string,
		) => {
			const benefit = await kit.internalAdapter.createBenefit({
				type: BenefitType.LICENSE_KEYS,
				name: "License",
				slug: `license-${randomUUID()}`,
				properties: {},
			});
			await grantBenefitsForPurchase(context, {
				customerId,
				benefitIds: [benefit.id],
				paymentIntentId,
			});
			return (
				await kit.internalAdapter.findBenefitGrantsByPaymentIntent(
					paymentIntentId,
				)
			).map((grant) => grant.status);
		};

		test("processing a refund queues its reversal", async () => {
			const { intent } = await seedSucceededIntent();
			// SAFETY: DirectEndpoint is the erased direct-call signature for payment endpoints.
			const createRefundEndpoint = createRefund(rateLimiters) as DirectEndpoint;
			const pending = await callRefundEndpoint(createRefundEndpoint, {
				body: { payment_intent_id: intent.id },
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
					headers: { "idempotency-key": randomUUID() },
				}),
				asResponse: true,
			});
			enqueuedJobs.length = 0;

			// SAFETY: DirectEndpoint is the erased direct-call signature for payment endpoints.
			const processRefundEndpoint = processRefund(
				rateLimiters,
			) as DirectEndpoint;
			const processed = await callRefundEndpoint(processRefundEndpoint, {
				body: {},
				params: { id: pending.id },
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
				}),
				asResponse: true,
			});

			expect(processed.status).toBe(RefundStatus.PROCESSING);
			expect(enqueuedJobs).toEqual(["payment:refund_send"]);
			const stored = await kit.internalAdapter.findPaymentIntentById(intent.id);
			expect(stored?.status).toBe(PaymentIntentStatus.SUCCEEDED);
		});

		test("a purchase grants its benefits", async () => {
			const { customer, intent } = await seedSucceededIntent();

			expect(await grantLicense(customer.id, intent.id)).toEqual([
				BenefitGrantStatus.GRANTED,
			]);
		});

		test("a full refund revokes the benefits of the purchase", async () => {
			const { customer, intent } = await seedSucceededIntent();
			await grantLicense(customer.id, intent.id);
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

			await handleRefundResult(
				{
					refund_id: refund.id,
					provider: PROVIDER,
					provider_account_id: "600000",
					provider_event_id: `reversal-${randomUUID()}`,
					provider_event_payload_hash: `hash-${randomUUID()}`,
					result_code: 0,
					result_description: "Reversal accepted",
				},
				context,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
			);

			expect(
				(await kit.internalAdapter.findRefundById(refund.id))?.status,
			).toBe(RefundStatus.SUCCEEDED);
			expect(
				(
					await kit.internalAdapter.findBenefitGrantsByPaymentIntent(intent.id)
				).map((grant) => grant.status),
			).toEqual([BenefitGrantStatus.REVOKED]);
		});
	},
);

import { setDefaultTimeout } from "bun:test";

import { Currency, PaymentIntentStatus } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { markStkAttemptOutcomeUnknown } from "@/core/payments/attempts/attempt-rounds";
import { processStkCallback } from "@/core/providers/daraja/process";
import { createQueues } from "@/core/queue/queues/queue.config";
import {
	handlePaymentCallbackDurable,
	resolveUnconfirmedPaymentInitiations,
} from "@/core/queue/workers/payments";
import { createRuntimeEvents } from "@/core/runtime/events";
import type { SenlyOptions } from "@/core/types/init";
import type { InternalQueues } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";
import { seedStkRound } from "@/test-support/stk-prompt-attempts";

describe.skipIf(integrationUnavailableReason() !== null)(
	"late STK success after the unconfirmed-initiation sweep (real PostgreSQL + Redis)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-late-unconfirmed-${Math.trunc(process.hrtime()[1]).toString(36)}`,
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
			await Promise.all(
				Object.values(queues).map((queue) => queue.obliterate({ force: true })),
			);
		});

		const queuedCallbacks = async () =>
			(await queues.payment.getJobs(["waiting", "prioritized", "delayed"]))
				.filter((job) => job?.data.type === "callback")
				.map((job) => job!);

		test("a success for a prompt whose push timed out still reaches its intent after the 5-minute sweep failed it", async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `late-${Date.now()}@example.com`,
				first_name: "Wanjiru",
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 1_000,
				currency: Currency.KES,
				phone_number: "+254711111111",
				customer_id: customer.id,
				provider: "DARAJA",
			});
			const intentId = stripPrefix(intent.id);
			await kit.pool.query(
				`update payment_intents
				    set status = 'PROCESSING',
				        updated_at = now() - interval '10 minutes'
				  where id = $1`,
				[intentId],
			);
			const stores = {
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				paymentRegistry: undefined,
			};
			const round = await seedStkRound(stores, intentId);
			await kit.internalAdapter.claimPaymentInitiationAttempt(intentId, round);
			await markStkAttemptOutcomeUnknown(
				stores,
				(await kit.internalAdapter.findPaymentIntentById(intentId))!,
				round,
			);
			await kit.pool.query(
				`update payment_attempts
				    set sent_at = now() - interval '10 minutes'
				  where payment_intent_id = $1`,
				[intentId],
			);

			await resolveUnconfirmedPaymentInitiations(
				partialFake<Parameters<typeof resolveUnconfirmedPaymentInitiations>[0]>(
					{ logger: { error: () => {} } },
				),
				kit.internalAdapter,
				queues,
				{
					before: new Date(Date.now() - 5 * 60_000),
					limit: 100,
				},
			);
			const [sweepResult] = await queuedCallbacks();
			await handlePaymentCallbackDurable(
				sweepResult!.data.data,
				partialFake<Parameters<typeof handlePaymentCallbackDurable>[1]>({
					runtimeEvents: createRuntimeEvents(),
					options: { version: DEFAULT_VERSION },
					logger: {
						info: () => {},
						warn: () => {},
						error: () => {},
						set: () => {},
						logWarning: () => {},
						flush: async () => {},
					},
					internalAdapter: kit.internalAdapter,
					adapter: kit.adapter,
					paymentRegistry: createTestPaymentRegistry(),
				}),
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
			);
			const afterSweep =
				await kit.internalAdapter.findPaymentIntentById(intentId);
			expect(afterSweep?.status).toBe(
				PaymentIntentStatus.REQUIRES_CONFIRMATION,
			);
			expect(afterSweep?.latest_attempt?.status).toBe("FAILED");
			await queues.payment.obliterate({ force: true });

			const result = await processStkCallback(
				{
					internalAdapter: kit.internalAdapter,
					internalQueues: queues,
					options: partialFake<SenlyOptions>({ version: DEFAULT_VERSION }),
				},
				{
					Body: {
						stkCallback: {
							MerchantRequestID: "mr_LATE0001",
							CheckoutRequestID: "ws_CO_LATE0001",
							ResultCode: 0,
							ResultDesc: "The service request is processed successfully.",
							CallbackMetadata: {
								Item: [
									{ Name: "Amount", Value: 10 },
									{ Name: "MpesaReceiptNumber", Value: "TJKLATE001" },
									{ Name: "TransactionDate", Value: 20261109120000 },
									{ Name: "PhoneNumber", Value: 254711111111 },
								],
							},
						},
					},
				},
			);

			expect({
				matched: result.matched,
				queued: (await queuedCallbacks()).map((job) =>
					stripPrefix(job.data.data.payment_intent_id),
				),
			}).toEqual({ matched: true, queued: [intentId] });
		});
	},
);

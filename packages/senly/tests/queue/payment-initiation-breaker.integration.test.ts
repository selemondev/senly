import { randomUUID } from "node:crypto";

import { Currency, PaymentIntentStatus, PaymentProviders } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import {
	createProviderCircuitBreakers,
	DARAJA_BREAKER_RESET_MS,
} from "@/core/circuit-breaker";
import { PaymentProgress } from "@/core/payments/progress-events";
import type { DarajaClient } from "@/core/providers/daraja/types";
import { enqueuePaymentInitiation } from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import type { WorkerInstances } from "@/core/queue/workers/worker.config";
import {
	createWorkers,
	shutdownWorkers,
	STK_BREAKER_WAIT_CAP_MS,
} from "@/core/queue/workers/worker.config";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

describe.skipIf(integrationUnavailableReason() !== null)(
	"Daraja jobs refused by an open breaker (real PostgreSQL + BullMQ)",
	{ timeout: 60_000 },
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let workers: WorkerInstances;
		const breakers = createProviderCircuitBreakers();
		const stkPush = vi.fn();
		const darajaClient = { stkPush } as never as DarajaClient;
		const emitted: string[] = [];

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			const prefix = `test-breaker-${Math.trunc(process.hrtime()[1]).toString(36)}`;
			queues = createQueues({ connection: redis.connection, prefix });
			breakers.darajaFn.open();
			// SAFETY: the STK job reads only these context fields.
			workers = createWorkers({
				context: {
					options: { version: DEFAULT_VERSION },
					version: DEFAULT_VERSION,
					appName: "test",
					baseURL: "https://merchant.example.com",
					tunnelURL: "",
					adapter: kit.adapter,
					internalAdapter: kit.internalAdapter,
					internalQueues: queues,
					runtimeEvents: {
						emit: <T extends { type: string }>(event: T) => {
							emitted.push(event.type);
							return event;
						},
					},
					plugins: [],
					pluginEvents: {},
				} as unknown as PaymentContext,
				connection: redis.connection,
				prefix,
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				darajaClient,
				breakers,
				queues,
				apiVersion: DEFAULT_VERSION,
				webhookSecret: "test_webhook_secret",
			});
			await workers.payment.waitUntilReady();
		}, 120_000);

		afterAll(async () => {
			if (workers) await shutdownWorkers(workers);
			breakers.darajaFn.shutdown();
			breakers.webhook.shutdown();
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await kit?.teardown();
		});

		let customers = 0;
		const createCustomer = () =>
			kit.internalAdapter.createCustomer({
				email: `breaker-${randomUUID()}@example.com`,
				first_name: "Achieng",
				phone_number: `+25471234560${(customers += 1)}`,
			});

		const createIntent = async () => {
			const customer = await createCustomer();
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 10_000,
				currency: Currency.KES,
				phone_number: "+254712345678",
				customer_id: customer.id,
				provider: PaymentProviders.DARAJA,
			});
			return { customer, intent };
		};

		const stkJobData = (paymentIntentId: string) => ({
			payment_intent_id: paymentIntentId,
			provider: PaymentProviders.DARAJA,
			provider_account_id: "daraja",
			phone_number: "254712345678",
			amount: 10_000,
			currency: "KES" as const,
		});

		test("an STK job is delayed for the breaker reset time with no attempt used, no last_error and no prompt events, then sends one prompt_requested", async () => {
			breakers.darajaFn.open();
			emitted.length = 0;
			const { intent } = await createIntent();
			const before = Date.now();
			const job = await enqueuePaymentInitiation(queues, stkJobData(intent.id));

			await vi.waitFor(
				async () => expect(await job.getState()).toBe("delayed"),
				{ timeout: 10_000 },
			);

			const delayed = await queues.payment.getJob(job.id!);
			const stored = await kit.internalAdapter.findPaymentIntentById(intent.id);
			expect(delayed?.attemptsMade).toBe(0);
			expect(delayed!.timestamp + delayed!.delay).toBeGreaterThanOrEqual(
				before + DARAJA_BREAKER_RESET_MS,
			);
			expect(stkPush).not.toHaveBeenCalled();
			expect(stored?.last_error ?? null).toBeNull();
			expect(stored?.status).toBe(intent.status);
			expect(emitted).not.toContain(PaymentProgress.PROMPT_REJECTED);
			expect(emitted).not.toContain(PaymentProgress.PROMPT_REQUESTED);

			breakers.darajaFn.close();
			stkPush.mockResolvedValueOnce({
				MerchantRequestID: "mr_breaker",
				CheckoutRequestID: "ws_CO_breaker",
				ResponseCode: "0",
				ResponseDescription: "Success",
				CustomerMessage: "Success",
			});
			await delayed!.promote();
			await vi.waitFor(
				async () => expect(await job.getState()).toBe("completed"),
				{ timeout: 10_000 },
			);

			expect(stkPush).toHaveBeenCalledTimes(1);
			expect(
				emitted.filter((type) => type === PaymentProgress.PROMPT_REQUESTED),
			).toHaveLength(1);
			expect(emitted).toContain(PaymentProgress.PROMPT_ACCEPTED);
			expect(emitted).not.toContain(PaymentProgress.PROMPT_REJECTED);
		});

		test("an STK job older than its breaker wait cap uses an attempt and fails with provider_unavailable", async () => {
			breakers.darajaFn.open();
			stkPush.mockClear();
			const { intent } = await createIntent();
			const job = await enqueuePaymentInitiation(
				queues,
				stkJobData(intent.id),
				{
					timestamp: Date.now() - STK_BREAKER_WAIT_CAP_MS - 1_000,
					attempts: 1,
				},
			);

			await vi.waitFor(
				async () => expect(await job.getState()).toBe("failed"),
				{ timeout: 10_000 },
			);

			const failed = await queues.payment.getJob(job.id!);
			const stored = await kit.internalAdapter.findPaymentIntentById(intent.id);
			expect(failed?.attemptsMade).toBe(1);
			expect(stkPush).not.toHaveBeenCalled();
			expect(stored?.status).toBe(PaymentIntentStatus.FAILED);
			expect(stored?.last_error?.code).toBe("provider_unavailable");
		});
	},
);

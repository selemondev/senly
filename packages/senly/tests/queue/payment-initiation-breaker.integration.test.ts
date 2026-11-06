import { PaymentProviders } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import {
	createProviderCircuitBreakers,
	DARAJA_BREAKER_RESET_MS,
} from "@/core/circuit-breaker";
import type { DarajaClient } from "@/core/providers/daraja/types";
import { enqueuePaymentInitiation } from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import type { WorkerInstances } from "@/core/queue/workers/worker.config";
import {
	createWorkers,
	shutdownWorkers,
} from "@/core/queue/workers/worker.config";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { InternalQueues } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

describe.skipIf(redisUnavailableReason() !== null)(
	"STK initiation refused by an open breaker (real BullMQ)",
	{ timeout: 60_000 },
	() => {
		let redis: TestRedis;
		let queues: InternalQueues;
		let workers: WorkerInstances;
		const breakers = createProviderCircuitBreakers();
		const stkPush = vi.fn();

		beforeAll(async () => {
			redis = await createTestRedis();
			const prefix = `test-breaker-${Math.trunc(process.hrtime()[1]).toString(36)}`;
			queues = createQueues({ connection: redis.connection, prefix });
			breakers.darajaFn.open();
			// SAFETY: the handler reads only the intent, the update call and the progress emitter before the breaker refuses.
			workers = createWorkers({
				context: {
					runtimeEvents: { emit: () => ({}) },
				} as never as PaymentContext,
				connection: redis.connection,
				prefix,
				adapter: {} as DBAdapter,
				internalAdapter: {
					findPaymentIntentById: async () => ({
						id: "pi_breaker",
						status: "PROCESSING",
						test_clock_id: null,
						provider_metadata: {},
					}),
					updatePaymentIntent: async () => ({}),
				} as never as InternalAdapter,
				darajaClient: { stkPush } as never as DarajaClient,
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
		});

		test("moves the job to delayed for the breaker reset time without using an attempt", async () => {
			const before = Date.now();
			const job = await enqueuePaymentInitiation(queues, {
				payment_intent_id: "pi_breaker",
				provider: PaymentProviders.DARAJA,
				provider_account_id: "daraja",
				phone_number: "254712345678",
				amount: 10_000,
				currency: "KES",
			});

			await vi.waitFor(
				async () => expect(await job.getState()).toBe("delayed"),
				{ timeout: 10_000 },
			);

			const delayed = await queues.payment.getJob(job.id!);
			expect(delayed?.attemptsMade).toBe(0);
			expect(delayed!.timestamp + delayed!.delay).toBeGreaterThanOrEqual(
				before + DARAJA_BREAKER_RESET_MS,
			);
			expect(stkPush).not.toHaveBeenCalled();
		});
	},
);

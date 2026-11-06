import { randomUUID } from "node:crypto";

import { Currency, PaymentProviders, RefundStatus } from "@senly/shared";
import { QueueEvents } from "bullmq";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import type { ProviderCircuitBreakers } from "@/core/circuit-breaker";
import { stripPrefix } from "@/core/db/utils";
import type { DarajaClient } from "@/core/providers/daraja/types";
import { createQueues } from "@/core/queue/queues/queue.config";
import type { WorkerInstances } from "@/core/queue/workers/worker.config";
import { createWorkers } from "@/core/queue/workers/worker.config";
import type { PaymentContext } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const skip = integrationUnavailableReason();
const logger = {
	debug: () => {},
	info: () => {},
	warn: () => {},
	error: () => {},
};

describe.skipIf(skip !== null)(
	"refund status sweep (real BullMQ + Postgres)",
	{ timeout: 60_000 },
	() => {
		let database: TestDatabase;
		let redis: TestRedis;
		let queues: ReturnType<typeof createQueues>;
		let workers: WorkerInstances;
		let paymentEvents: QueueEvents;

		beforeAll(async () => {
			database = await createTestDatabase();
			redis = await createTestRedis();
			const prefix = `test-refund-sweep-${Math.trunc(process.hrtime()[1]).toString(36)}`;
			queues = createQueues({ connection: redis.connection, prefix });
			workers = createWorkers({
				context: { logger, options: {} } as unknown as PaymentContext,
				connection: redis.connection,
				prefix,
				adapter: database.adapter,
				internalAdapter: database.internalAdapter,
				darajaClient: {} as DarajaClient,
				breakers: {} as ProviderCircuitBreakers,
				queues,
				apiVersion: DEFAULT_VERSION,
				webhookSecret: "test_webhook_secret",
			});
			paymentEvents = new QueueEvents(queues.payment.name, {
				connection: redis.connection,
			});
			await paymentEvents.waitUntilReady();
			await workers.payment.waitUntilReady();
			await workers.payment.pause();
		}, 120_000);

		afterAll(async () => {
			await paymentEvents?.close();
			await Promise.allSettled(
				Object.values(workers ?? {})
					.filter((worker) => worker && "close" in worker)
					.map((worker) => worker!.close()),
			);
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await database?.teardown();
		});

		beforeEach(async () => {
			await database.reset();
		});

		const staleProcessingRefund = async (
			providerMetadata: Record<string, unknown> | null,
		) => {
			const customer = await database.internalAdapter.createCustomer({
				email: `sweep-${randomUUID()}@example.com`,
				first_name: "Akinyi",
				phone_number: "+254700000077",
			});
			const intent = await database.internalAdapter.createPaymentIntent({
				amount: 1_000,
				currency: Currency.KES,
				phone_number: "+254700000077",
				customer_id: customer.id,
				provider: PaymentProviders.DARAJA,
			});
			const refund = await database.internalAdapter.createRefund({
				payment_intent_id: intent.id,
				customer_id: customer.id,
				amount: 1_000,
				currency: Currency.KES,
				provider: PaymentProviders.DARAJA,
			});
			await database.pool.query(
				`update refunds set status = 'PROCESSING', provider_metadata = $2,
				   updated_at = now() - interval '2 hours' where id = $1`,
				[stripPrefix(refund.id), providerMetadata],
			);
			return refund.id;
		};

		const runSweep = async () => {
			await workers.payment.resume();
			try {
				const job = await queues.payment.add("refund-status-sweep", {
					type: "refund_status_sweep",
				});
				return (await job.waitUntilFinished(paymentEvents)) as Record<
					string,
					number
				>;
			} finally {
				await workers.payment.pause();
			}
		};

		test("re-queues a PROCESSING refund whose reversal was never sent", async () => {
			const refundId = await staleProcessingRefund(null);

			const result = await runSweep();
			const job = await queues.payment.getJob(`refund-init-${refundId}`);

			expect(result).toMatchObject({ candidates: 1, reenqueued: 1 });
			expect(job?.data).toEqual({
				type: "refund_initiation",
				data: {
					refund_id: refundId,
					provider: PaymentProviders.DARAJA,
					provider_account_id: expect.any(String),
				},
			});
		});

		test("never re-queues a refund whose reversal request was recorded", async () => {
			const refundId = await staleProcessingRefund({
				reversal_requested_at_ms: Date.now() - 2 * 60 * 60_000,
			});

			const result = await runSweep();

			expect(result.reenqueued).toBe(0);
			expect(
				await queues.payment.getJob(`refund-init-${refundId}`),
			).toBeFalsy();
			expect(
				(await database.internalAdapter.findRefundById(refundId))?.status,
			).toBe(RefundStatus.PROCESSING);
		});
	},
);

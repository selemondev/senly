import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { WebHookStatus } from "@senly/shared";
import { Redis } from "ioredis";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { createQueues } from "@/core/queue/queues/queue.config";
import { reconcileWebhookDeliveries } from "@/core/queue/workers/worker.config";
import type { WorkerInstances } from "@/core/queue/workers/worker.config";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

import type { Receiver } from "./webhook-delivery-kit";
import {
	closeQueues,
	closeWorkers,
	deliveryRow,
	emitInvoicePaid,
	routeWebhooksTo,
	seedEndpoint,
	startReceiver,
	startWorkers,
	waitFor,
} from "./webhook-delivery-kit";

const skip = integrationUnavailableReason();

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const EXPECTED_GAPS_MS = [
	5 * MINUTE_MS,
	30 * MINUTE_MS,
	2 * HOUR_MS,
	5 * HOUR_MS,
	10 * HOUR_MS,
	18 * HOUR_MS,
	18 * HOUR_MS,
	18 * HOUR_MS,
];
const TOLERANCE = 0.25;
const MEASUREMENT_SLACK_MS = 2_000;
const DELAYED_SCORE_UNITS = 0x1000;

describe.skipIf(skip !== null)(
	"webhook retry schedule against an endpoint that always answers 500 (real BullMQ + PostgreSQL)",
	() => {
		setDefaultTimeout(180_000);
		let database: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let workers: WorkerInstances;
		let receiver: Receiver;
		let inspector: Redis;

		beforeAll(async () => {
			database = await createTestDatabase();
			redis = await createTestRedis();
			receiver = await startReceiver();
			inspector = new Redis({
				host: redis.host,
				port: redis.port,
			});
			const prefix = `test-webhook-schedule-${randomUUID().slice(0, 8)}`;
			queues = createQueues({ connection: redis.connection, prefix });
			workers = await startWorkers({
				database,
				connection: redis.connection,
				prefix,
				queues,
			});
		}, 120_000);

		afterAll(async () => {
			await closeWorkers(workers);
			await closeQueues(queues);
			inspector?.disconnect();
			await receiver?.close();
			await redis?.teardown();
			await database?.teardown();
		});

		beforeEach(async () => {
			await database.reset();
			await queues.webhook.obliterate({ force: true });
			receiver.requests.length = 0;
			receiver.answer = () => ({ status: 500 });
			routeWebhooksTo(receiver);
		}, 60_000);

		afterEach(() => {
			vi.restoreAllMocks();
		});

		it.each([1, 7])(
			"preserves the retry deadline across repeated queue loss after %i prior attempts",
			async (previous) => {
				await seedEndpoint(database);
				const { deliveries } = await emitInvoicePaid(database);
				const delivery = deliveries[0];
				if (!delivery) throw new Error("the event created no delivery");
				await database.pool.query(
					`update webhook_deliveries set status = 'RETRYING', attempts = $1,
				 next_retry_at = now() - interval '1 minute' where id = $2`,
					[previous, stripPrefix(delivery.id)],
				);
				await reconcileWebhookDeliveries(database.internalAdapter, queues);
				const jobId = `wh-${delivery.id}`;
				const score = await waitFor(
					() => inspector.zscore(queues.webhook.toKey("delayed"), jobId),
					(value) => value !== null,
					{ timeoutMs: 10_000, label: "recovered job delayed" },
				);
				const due = Math.floor(Number(score) / DELAYED_SCORE_UNITS);
				const row = await deliveryRow(database, delivery.id);
				expect(row.attempts).toBe(previous + 1);
				expect(due).toBeGreaterThan(Date.now());
				expect(
					Math.abs((row.next_retry_at?.getTime() ?? 0) - due),
				).toBeLessThan(3000);
				await queues.webhook.remove(jobId);
				await reconcileWebhookDeliveries(database.internalAdapter, queues);
				expect(await queues.webhook.getJobState(jobId)).toBe("unknown");
				expect(receiver.requests).toHaveLength(1);
			},
		);

		it("an endpoint that always answers 500 gets 9 attempts with gaps of 5 min, 30 min, 2 h, 5 h, 10 h and 18 h three times, each within 25%, then the delivery ends FAILED", async () => {
			await seedEndpoint(database);
			const { deliveries } = await emitInvoicePaid(database, queues);
			const delivery = deliveries[0];
			if (!delivery) throw new Error("the event created no delivery");
			const jobId = `wh-${delivery.id}`;
			const delayedKey = queues.webhook.toKey("delayed");

			const queuedGapsMs: number[] = [];
			const recordedGapsMs: number[] = [];
			for (let attempt = 1; attempt <= EXPECTED_GAPS_MS.length + 1; attempt++) {
				const request = await waitFor(
					() => receiver.requests[attempt - 1],
					(found) => found?.answeredAt != null,
					{ timeoutMs: 30_000, label: `request ${attempt} at the receiver` },
				);
				if (attempt > EXPECTED_GAPS_MS.length) break;
				const answeredAt = request?.answeredAt ?? 0;

				const dueAt = await waitFor(
					async () => {
						const score = await inspector.zscore(delayedKey, jobId);
						return score === null
							? null
							: Math.floor(Number(score) / DELAYED_SCORE_UNITS);
					},
					(due) => due !== null,
					{ timeoutMs: 30_000, label: `retry ${attempt} queued as delayed` },
				);
				queuedGapsMs.push((dueAt ?? 0) - answeredAt);

				const recorded = await waitFor(
					() => deliveryRow(database, delivery.id),
					(row) =>
						row.next_retry_at !== null &&
						Math.abs(row.next_retry_at.getTime() - (dueAt ?? 0)) <= 3_000,
					{
						timeoutMs: 30_000,
						label: `next_retry_at recorded after attempt ${attempt}`,
					},
				);
				const saved = await database.internalAdapter.findWebhookDeliveryById(
					stripPrefix(delivery.id),
				);
				expect(saved?.headers).toMatchObject({
					"webhook-id": delivery.id,
					"senly-attempt": String(attempt),
					"webhook-signature": request?.headers["webhook-signature"],
				});
				recordedGapsMs.push(
					(recorded.next_retry_at?.getTime() ?? 0) - answeredAt,
				);

				const job = await queues.webhook.getJob(jobId);
				await job?.promote();
			}

			const finished = await waitFor(
				() => deliveryRow(database, delivery.id),
				(row) => row.status === WebHookStatus.FAILED,
				{ timeoutMs: 30_000, label: "delivery FAILED" },
			);
			await delay(1_500);

			const withinTolerance = (gaps: number[]) =>
				gaps.map((gap, index) => {
					const expected = EXPECTED_GAPS_MS[index] ?? 0;
					return (
						gap >= expected * (1 - TOLERANCE) - MEASUREMENT_SLACK_MS &&
						gap <= expected * (1 + TOLERANCE) + MEASUREMENT_SLACK_MS
					);
				});
			expect(receiver.requests).toHaveLength(9);
			expect(receiver.requests.map((r) => r.headers["senly-attempt"])).toEqual([
				"1",
				"2",
				"3",
				"4",
				"5",
				"6",
				"7",
				"8",
				"9",
			]);
			expect(queuedGapsMs).toHaveLength(8);
			expect(withinTolerance(queuedGapsMs)).toEqual(Array(8).fill(true));
			expect(withinTolerance(recordedGapsMs)).toEqual(Array(8).fill(true));
			expect(finished).toMatchObject({
				status: WebHookStatus.FAILED,
				attempts: 9,
				next_retry_at: null,
			});
			expect(await queues.webhook.getJobState(jobId)).toBe("failed");
		}, 150_000);
	},
);

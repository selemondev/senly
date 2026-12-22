import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { enqueueInvoiceFinalize } from "@/core/queue/queues/jobs";
import { closeQueue, createQueues } from "@/core/queue/queues/queue.config";
import {
	registerScheduledJobs,
	removeScheduledJobs,
} from "@/core/queue/scheduler";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const skip = redisUnavailableReason();

const ENQUEUE_BOUND_MS = 2_000;

describe.skipIf(skip !== null)("queue lifecycle (real Redis + BullMQ)", () => {
	let redis: TestRedis;
	let queues: InternalQueues;
	let retries = 0;
	const retryDelay = 25;

	beforeAll(async () => {
		redis = await createTestRedis();
		queues = createQueues({
			connection: {
				host: redis.host,
				port: redis.port,
				retryStrategy() {
					retries++;
					return retryDelay;
				},
			},
			prefix: `test-lifecycle-${Math.trunc(process.hrtime()[1]).toString(36)}`,
		});
	}, 60_000);

	afterAll(async () => {
		await Promise.allSettled(
			Object.values(queues ?? {}).map((queue) => closeQueue(queue)),
		);
		await redis?.teardown();
	});

	it("removes every scheduler it registers", async () => {
		await registerScheduledJobs(queues);
		const registered = await Promise.all(
			Object.values(queues).map((queue) => queue.getJobSchedulersCount()),
		);
		expect(registered.reduce((total, count) => total + count, 0)).toBe(22);

		await removeScheduledJobs(queues);

		const left = await Promise.all(
			Object.values(queues).map((queue) => queue.getJobSchedulersCount()),
		);
		expect(left).toEqual(left.map(() => 0));
	});

	it("rejects an enqueue within 2 seconds and stops retrying on shutdown while Redis is down", async () => {
		await queues.invoice.waitUntilReady();
		const disconnected = Promise.withResolvers<void>();
		queues.invoice.on("error", () => disconnected.resolve());
		await redis.teardown();
		await disconnected.promise;

		const started = performance.now();
		const outcome = await enqueueInvoiceFinalize(queues, {
			invoice_id: "in_offline",
		}).then(
			() => "added",
			() => "rejected",
		);

		expect(outcome).toBe("rejected");
		expect(performance.now() - started).toBeLessThan(ENQUEUE_BOUND_MS);

		await Promise.all(Object.values(queues).map(closeQueue));
		const attempts = retries;
		expect(attempts).toBeGreaterThan(0);
		await new Promise((resolve) => setTimeout(resolve, retryDelay * 4));
		expect(retries).toBe(attempts);
	});
});

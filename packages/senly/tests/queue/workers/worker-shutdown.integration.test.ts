import { describe, expect, test, vi } from "vitest";

import { bullmq } from "@/core/queue/bullmq";
import { shutdownWorker } from "@/core/queue/workers/shutdown";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

describe.skipIf(redisUnavailableReason() !== null)("worker shutdown", () => {
	test("finishes active work during Redis recovery without waiting for the idle poll", async () => {
		const { Queue, Worker } = bullmq();
		const redis = await createTestRedis();
		const queue = new Queue("shutdown", { connection: redis.connection });
		const finish = Promise.withResolvers<void>();
		const worker = new Worker(queue.name, async () => finish.promise, {
			connection: redis.connection,
			concurrency: 2,
		});
		try {
			const active = await queue.add("active", {});
			const later = await queue.add("later", {}, { delay: 60_000 });
			await vi.waitFor(
				async () => {
					expect(await active.getState()).toBe("active");
					const workers = await queue.getWorkers();
					expect(workers.some((w) => w.cmd === "bzpopmin")).toBe(true);
				},
				{ timeout: 10_000 },
			);
			const client = await worker.getBackend().blockingClient;
			if (!client) throw new Error("Missing blocking Redis client");
			const closed = Promise.withResolvers<void>();
			worker.once("closing", () => finish.resolve());
			client.once("connect", () => {
				const deadline = setTimeout(
					() => closed.reject(new Error("Worker shutdown took over 5 seconds")),
					5_000,
				).unref();
				void shutdownWorker(worker)
					.finally(() => clearTimeout(deadline))
					.then(closed.resolve, closed.reject);
			});
			client.disconnect(true);
			await closed.promise;
			expect(await active.getState()).toBe("completed");
			expect(await later.getState()).toBe("delayed");
		} finally {
			finish.resolve();
			await worker.close();
			await queue.close();
			await redis.teardown();
		}
	}, 60_000);
});

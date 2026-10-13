import { createRequire } from "node:module";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createQueues } from "@/core/queue/queues/queue.config";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

import type { JobsQueue } from "../src/lanes/jobs/queue-like";
import {
	bulkJobs,
	cleanQueue,
	enqueueJob,
	pauseQueue,
	promoteJob,
	removeJob,
	resumeQueue,
	retryJob,
	runSchedulerNow,
} from "../src/lanes/jobs/write";

interface JobData {
	fail?: boolean;
	index?: number;
}

type Queue = InternalQueues["payment"];

type WorkerEvent = "active" | "completed" | "failed";
interface TestWorker {
	on(event: WorkerEvent, listener: (job?: { id?: string }) => void): void;
	close(): Promise<void>;
}
type WorkerClass = new (
	name: string,
	processor: (job: { data: JobData }) => Promise<void>,
	opts: { connection: TestRedis["connection"] },
) => TestWorker;

// Studio does not depend on bullmq; the worker that drives jobs to failed or active comes from @senly/core's copy.
// SAFETY: `Worker` is bullmq's class, whose constructor and events are a superset of `WorkerClass`.
const { Worker } = createRequire(
	new URL("../../senly/package.json", import.meta.url),
)("bullmq") as { Worker: WorkerClass };

const skip = redisUnavailableReason();

/** Resolves once the worker has emitted one of `events` for every id. */
const whenAll = (
	worker: TestWorker,
	events: readonly WorkerEvent[],
	ids: readonly string[],
): Promise<void> => {
	const pending = new Set(ids);
	const { promise, resolve } = Promise.withResolvers<void>();
	for (const event of events) {
		worker.on(event, (job) => {
			if (job?.id !== undefined) pending.delete(job.id);
			if (pending.size === 0) resolve();
		});
	}
	return promise;
};

const stateOf = async (queue: Queue, id: string): Promise<string | undefined> =>
	(await queue.getJob(id))?.getState();

describe.skipIf(skip !== null)("jobs lane writes", () => {
	let redis: TestRedis;
	let queues: InternalQueues;
	let lane: JobsQueue[];
	let payment: Queue;

	const add = async (
		data: JobData,
		opts: { delay?: number } = {},
	): Promise<string> => {
		const job = await payment.add("payment.check", data, {
			attempts: 1,
			...opts,
		});
		if (job.id === undefined) throw new Error("job added without an id");
		return job.id;
	};

	/** Runs every waiting payment job through a worker that fails jobs whose payload asks it to. */
	const finish = async (ids: readonly string[]): Promise<void> => {
		const worker = new Worker(
			payment.name,
			async (job) => {
				if (job.data.fail === true) throw new Error("card declined");
			},
			{ connection: redis.connection },
		);
		const settled = whenAll(worker, ["completed", "failed"], ids);
		try {
			await settled;
		} finally {
			await worker.close();
		}
	};

	beforeAll(async () => {
		redis = await createTestRedis();
		queues = createQueues({ connection: redis.connection, prefix: "senly" });
		payment = queues.payment;
		lane = Object.entries(queues).flatMap(([key, queue]) =>
			queue === undefined ? [] : [{ key, queue }],
		);
	}, 60_000);

	afterAll(async () => {
		await Promise.all(
			Object.values(queues ?? {}).map((queue) => queue?.close()),
		);
		await redis?.teardown();
	});

	beforeEach(async () => {
		await Promise.all(
			Object.values(queues).map((queue) => queue?.obliterate({ force: true })),
		);
	});

	describe("retryJob", () => {
		it("moves a failed job back to waiting", async () => {
			const id = await add({ fail: true });
			await finish([id]);
			expect(await stateOf(payment, id)).toBe("failed");

			await retryJob(lane, { queue: payment.name, id });

			expect(await stateOf(payment, id)).toBe("waiting");
		});

		it("refuses a completed job, which runs again through Clone", async () => {
			const id = await add({});
			await finish([id]);
			expect(await stateOf(payment, id)).toBe("completed");

			await expect(
				retryJob(lane, { queue: payment.name, id }),
			).rejects.toMatchObject({ code: "job_state_conflict" });
			expect(await stateOf(payment, id)).toBe("completed");
		});

		it("refuses a job that has not finished", async () => {
			const id = await add({});
			await expect(
				retryJob(lane, { queue: payment.name, id }),
			).rejects.toMatchObject({ code: "job_state_conflict" });
		});

		it("names a missing job and an unknown queue", async () => {
			await expect(
				retryJob(lane, { queue: payment.name, id: "missing" }),
			).rejects.toMatchObject({ code: "unknown_job" });
			await expect(
				retryJob(lane, { queue: "senly-nowhere", id: "1" }),
			).rejects.toMatchObject({ code: "unknown_queue" });
		});
	});

	describe("promoteJob", () => {
		it("moves a delayed job to waiting", async () => {
			const id = await add({}, { delay: 60_000 });
			expect(await stateOf(payment, id)).toBe("delayed");

			await promoteJob(lane, { queue: payment.name, id });

			expect(await stateOf(payment, id)).toBe("waiting");
		});

		it("refuses a job that is not delayed", async () => {
			const id = await add({});
			await expect(
				promoteJob(lane, { queue: payment.name, id }),
			).rejects.toMatchObject({ code: "job_state_conflict" });
		});
	});

	describe("removeJob", () => {
		it("removes a waiting job", async () => {
			const id = await add({});

			expect(await removeJob(lane, { queue: payment.name, id })).toEqual({
				queue: payment.name,
				id,
				removed: true,
			});
			expect(await payment.getJob(id)).toBeUndefined();
		});

		it("refuses a running job", async () => {
			const id = await add({});
			const gate = Promise.withResolvers<void>();
			const worker = new Worker(payment.name, () => gate.promise, {
				connection: redis.connection,
			});
			try {
				await whenAll(worker, ["active"], [id]);
				await expect(
					removeJob(lane, { queue: payment.name, id }),
				).rejects.toMatchObject({ code: "job_state_conflict" });
			} finally {
				gate.resolve();
				await worker.close();
			}
			expect(await payment.getJob(id)).toBeDefined();
		});

		it("refuses a scheduler's next run", async () => {
			const next = await payment.upsertJobScheduler(
				"studio-test-scheduler",
				{ pattern: "0 0 1 1 *" },
				{ name: "poll-stuck-payments", data: { type: "status_poll" } },
			);
			const id = next?.id ?? "";
			expect(await stateOf(payment, id)).toBe("delayed");

			await expect(
				removeJob(lane, { queue: payment.name, id }),
			).rejects.toMatchObject({ code: "job_state_conflict" });
			expect(await payment.getJob(id)).toBeDefined();
		});
	});

	describe("bulkJobs", () => {
		it("retries the failed jobs and reports every other job by itself", async () => {
			const failed = await add({ fail: true });
			const completed = await add({});
			await finish([failed, completed]);
			const waiting = await add({});

			const result = await bulkJobs(lane, {
				action: "retry",
				jobs: [
					{ queue: payment.name, id: failed },
					{ queue: payment.name, id: completed },
					{ queue: payment.name, id: "missing" },
					{ queue: "senly-nowhere", id: waiting },
					{ queue: payment.name, id: waiting },
				],
			});

			expect(result.succeeded).toBe(1);
			expect(result.failed.map(({ id, queue }) => ({ id, queue }))).toEqual([
				{ queue: payment.name, id: completed },
				{ queue: payment.name, id: "missing" },
				{ queue: "senly-nowhere", id: waiting },
				{ queue: payment.name, id: waiting },
			]);
			expect(result.failed[0]?.message).toContain("completed");
			expect(result.failed[2]?.message).toContain("senly-nowhere");
			expect(await stateOf(payment, failed)).toBe("waiting");
			expect(await stateOf(payment, completed)).toBe("completed");
		});

		it("promotes only delayed jobs", async () => {
			const delayed = await add({}, { delay: 60_000 });
			const waiting = await add({});

			const result = await bulkJobs(lane, {
				action: "promote",
				jobs: [
					{ queue: payment.name, id: delayed },
					{ queue: payment.name, id: waiting },
				],
			});

			expect(result.succeeded).toBe(1);
			expect(result.failed).toEqual([
				{
					queue: payment.name,
					id: waiting,
					message: expect.stringContaining("waiting"),
				},
			]);
			expect(await stateOf(payment, delayed)).toBe("waiting");
		});

		it("removes more jobs than run at once", async () => {
			const ids = await Promise.all(
				Array.from({ length: 20 }, (_, index) => add({ index })),
			);

			const result = await bulkJobs(lane, {
				action: "remove",
				jobs: ids.map((id) => ({ queue: payment.name, id })),
			});

			expect(result).toEqual({ succeeded: 20, failed: [] });
			expect(await payment.getJobCounts("waiting")).toMatchObject({
				waiting: 0,
			});
		});

		it("reports a lost connection without its host and port", async () => {
			const unreachable: JobsQueue = {
				key: "payment",
				// SAFETY: the object's prototype is `payment`, so every Queue member resolves through it.
				queue: Object.assign(Object.create(payment) as Queue, {
					getJob: () =>
						Promise.reject(new Error("connect ECONNREFUSED 127.0.0.1:6379")),
				}),
			};

			const result = await bulkJobs([unreachable], {
				action: "remove",
				jobs: [{ queue: payment.name, id: "1" }],
			});

			expect(result.failed).toHaveLength(1);
			expect(result.failed[0]).toMatchObject({ queue: payment.name, id: "1" });
			expect(result.failed[0]?.message).not.toMatch(
				/127\.0\.0\.1|6379|ECONNREFUSED/,
			);
		});
	});

	it("pauses and resumes a queue", async () => {
		const paused = await pauseQueue(lane, payment.name);
		expect(paused).toMatchObject({ name: payment.name, paused: true });
		expect(await payment.isPaused()).toBe(true);

		const resumed = await resumeQueue(lane, payment.name);
		expect(resumed).toMatchObject({ name: payment.name, paused: false });
		expect(await payment.isPaused()).toBe(false);

		await expect(pauseQueue(lane, "senly-nowhere")).rejects.toMatchObject({
			code: "unknown_queue",
		});
	});

	describe("cleanQueue", () => {
		it("keeps waiting jobs younger than the grace period", async () => {
			await Promise.all([add({}), add({}), add({})]);
			expect(
				await cleanQueue(lane, payment.name, {
					state: "waiting",
					graceMs: 60_000,
				}),
			).toEqual({ removed: 0 });
			expect(
				await cleanQueue(lane, payment.name, { state: "waiting" }),
			).toEqual({ removed: 3 });
			expect(await payment.getJobCounts("waiting")).toMatchObject({
				waiting: 0,
			});
		});

		it("removes the waiting jobs a paused queue holds", async () => {
			await pauseQueue(lane, payment.name);
			await Promise.all([add({}), add({})]);
			expect(
				await cleanQueue(lane, payment.name, { state: "waiting" }),
			).toEqual({ removed: 2 });
			expect(await payment.getJobCounts("paused", "waiting")).toEqual({
				paused: 0,
				waiting: 0,
			});
		});

		it("removes failed jobs and leaves completed ones", async () => {
			const failed = await add({ fail: true });
			const completed = await add({});
			await finish([failed, completed]);
			expect(
				await cleanQueue(lane, payment.name, { state: "failed", graceMs: 0 }),
			).toEqual({ removed: 1 });
			expect(await payment.getJob(failed)).toBeUndefined();
			expect(await stateOf(payment, completed)).toBe("completed");
		});
	});

	describe("enqueueJob", () => {
		it("adds a job with delay, priority and attempts", async () => {
			const ref = await enqueueJob(lane, {
				queue: payment.name,
				name: "payment.check",
				data: { type: "check", payment_id: "pi_1" },
				delayMs: 60_000,
				priority: 5,
				attempts: 2,
			});

			expect(ref.queue).toBe(payment.name);
			const job = await payment.getJob(ref.id);
			expect(job?.name).toBe("payment.check");
			expect(job?.data).toEqual({ type: "check", payment_id: "pi_1" });
			expect(job?.opts).toMatchObject({
				delay: 60_000,
				priority: 5,
				attempts: 2,
			});
			expect(await job?.getState()).toBe("delayed");
		});

		it("keeps the queue's default options when none are given", async () => {
			const ref = await enqueueJob(lane, {
				queue: payment.name,
				name: "payment.check",
				data: {},
			});

			const job = await payment.getJob(ref.id);
			expect(job?.opts.attempts).toBe(3);
			expect(await job?.getState()).toBe("waiting");
		});

		it("refuses an unknown queue", async () => {
			await expect(
				enqueueJob(lane, { queue: "senly-nowhere", name: "x", data: {} }),
			).rejects.toMatchObject({ code: "unknown_queue" });
		});
	});

	describe("runSchedulerNow", () => {
		it("adds a one-off copy of the template and leaves the scheduler alone", async () => {
			await payment.upsertJobScheduler(
				"payment-status-sweep",
				{ every: 3_600_000 },
				{
					name: "payment.sweep",
					data: { type: "sweep", limit: 5 },
					opts: { attempts: 2 },
				},
			);
			const before = await payment.getJobSchedulers();

			const ref = await runSchedulerNow(
				lane,
				payment.name,
				"payment-status-sweep",
			);

			const job = await payment.getJob(ref.id);
			expect(job?.name).toBe("payment.sweep");
			expect(job?.data).toEqual({ type: "sweep", limit: 5 });
			expect(job?.opts.attempts).toBe(2);
			expect(job?.repeatJobKey).toBeUndefined();
			expect(job?.opts.repeat).toBeUndefined();
			expect(await job?.getState()).toBe("waiting");

			const scheduled = await payment.getJobs(["delayed", "waiting"]);
			const schedulerJobIds = scheduled
				.filter((entry) => entry.repeatJobKey === "payment-status-sweep")
				.map((entry) => entry.id);
			expect(schedulerJobIds.length).toBeGreaterThan(0);
			expect(schedulerJobIds).not.toContain(ref.id);
			expect(await payment.getJobSchedulers()).toEqual(before);
		});

		it("refuses an unknown scheduler", async () => {
			await expect(
				runSchedulerNow(lane, payment.name, "missing"),
			).rejects.toMatchObject({ code: "unknown_scheduler" });
		});
	});
});

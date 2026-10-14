import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createQueues } from "@/core/queue/queues/queue.config";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

import {
	readErrors,
	readHourly,
	readMetrics,
	sampleJobs,
} from "../src/lanes/jobs/analytics";
import {
	JOBS_SAMPLE_CAP,
	jobErrorsSchema,
	jobsMetricsSchema,
} from "../src/lanes/jobs/contract";
import type { JobsQueue } from "../src/lanes/jobs/queue-like";

const skip = redisUnavailableReason();

const NOW = Date.parse("2026-10-13T10:30:00.000Z");
const IN_WINDOW = JOBS_SAMPLE_CAP + 100;
// One second apart, ending a minute before NOW, so every job sits inside the last hour.
const finishedAt = (index: number) =>
	NOW - 60_000 - (IN_WINDOW - 1 - index) * 1000;

// Jobs are written straight into BullMQ's keys so finish times are exact; reads still go through BullMQ's `getJob`.
describe.skipIf(skip !== null)("jobs analytics sampling (real Redis)", () => {
	let redis: TestRedis;
	let raw: Redis;
	let queues: InternalQueues;
	let lane: JobsQueue[];
	let webhook: InternalQueues["webhook"];

	const seed = async (
		state: "completed" | "failed",
		id: string,
		finishedOn: number,
		extra: Record<string, string> = {},
	) => {
		await raw
			.multi()
			.hset(webhook.toKey(id), {
				name: `deliver-${state}`,
				data: JSON.stringify({ type: "webhook.deliver" }),
				opts: JSON.stringify({ attempts: 1 }),
				timestamp: String(finishedOn - 500),
				processedOn: String(finishedOn - 200),
				finishedOn: String(finishedOn),
				attemptsMade: "1",
				...extra,
			})
			.zadd(webhook.toKey(state), finishedOn, id)
			.exec();
	};

	beforeAll(async () => {
		redis = await createTestRedis();
		raw = new Redis({ host: redis.host, port: redis.port });
		queues = createQueues({ connection: redis.connection, prefix: "senly" });
		webhook = queues.webhook;
		lane = [{ key: "webhook", queue: webhook }];

		for (let index = 0; index < IN_WINDOW; index += 1) {
			await seed("completed", `c${index}`, finishedAt(index));
		}
		await seed("completed", "too-new", NOW + 1);
		await seed("completed", "too-old", NOW - 25 * 3_600_000);
		const failure = (id: string, invoice: string, at: number) =>
			seed("failed", id, at, {
				failedReason: `Invoice ${invoice} not found`,
				stacktrace: JSON.stringify([
					`InvoiceNotFoundError: Invoice ${invoice} not found\n    at finalize (worker.ts:12:3)`,
				]),
			});
		await failure("f1", "in_111", NOW - 3_600_000);
		await failure("f2", "in_222", NOW - 120_000);
	}, 120_000);

	afterAll(async () => {
		await Promise.all(
			Object.values(queues ?? {}).map((queue) => queue?.close()),
		);
		raw?.disconnect();
		await redis?.teardown();
	});

	it("returns the newest jobs of the window up to the cap", async () => {
		const { jobs, capped } = await sampleJobs(webhook, "completed", {
			from: NOW - 24 * 3_600_000,
			to: NOW,
		});
		expect(capped).toBe(true);
		expect(jobs).toHaveLength(JOBS_SAMPLE_CAP);
		expect(jobs[0]?.id).toBe(`c${IN_WINDOW - 1}`);
		expect(jobs.at(-1)?.id).toBe(`c${IN_WINDOW - JOBS_SAMPLE_CAP}`);
		expect(jobs.map((job) => job.id)).not.toContain("too-new");
		expect(jobs.map((job) => job.id)).not.toContain("too-old");
		expect(jobs[0]?.finishedOn).toBe(finishedAt(IN_WINDOW - 1));
	});

	it("respects both ends of a narrow window", async () => {
		const { jobs, capped } = await sampleJobs(webhook, "completed", {
			from: finishedAt(10),
			to: finishedAt(14),
		});
		expect(capped).toBe(false);
		expect(jobs.map((job) => job.id)).toEqual([
			"c14",
			"c13",
			"c12",
			"c11",
			"c10",
		]);
	});

	it("feeds metrics, exact hourly counts and error groups", async () => {
		const now = new Date(NOW);
		const metrics = jobsMetricsSchema.parse(await readMetrics(lane, now));
		expect(metrics.sampled).toBe(true);
		expect(metrics.summary).toMatchObject({
			completed: IN_WINDOW,
			failed: 2,
			p95DurationMs: 200,
			p95WaitMs: 300,
		});
		expect(metrics.summary.errorRate).toBeCloseTo(2 / (IN_WINDOW + 2));

		const hourly = await readHourly(lane, now);
		const counts = hourly.get(webhook.name) ?? [];
		expect(counts.reduce((sum, bucket) => sum + bucket.completed, 0)).toBe(
			IN_WINDOW,
		);
		expect(counts.reduce((sum, bucket) => sum + bucket.failed, 0)).toBe(2);

		const errors = jobErrorsSchema.parse(await readErrors(lane, now));
		expect(errors.groups).toHaveLength(1);
		expect(errors.groups[0]).toMatchObject({
			errorClass: "InvoiceNotFoundError",
			message: "Invoice in_<id> not found",
			sampleMessage: "Invoice in_222 not found",
			count: 2,
			queues: [webhook.name],
			names: ["deliver-failed"],
			latest: { queue: webhook.name, id: "f2" },
		});
	});
});

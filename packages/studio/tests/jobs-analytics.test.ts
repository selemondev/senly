import { describe, expect, it } from "vitest";

import {
	errorClassOf,
	fingerprint,
	maskMessage,
	percentile,
	readActivity,
	readErrors,
	readHourly,
	readMetrics,
} from "../src/lanes/jobs/analytics";
import {
	JOBS_SAMPLE_CAP,
	jobErrorsSchema,
	jobsActivitySchema,
	jobsMetricsSchema,
} from "../src/lanes/jobs/contract";
import type { JobListState } from "../src/lanes/jobs/contract";
import type {
	JobLike,
	JobsQueue,
	QueueLike,
	RedisLike,
} from "../src/lanes/jobs/queue-like";

const HOUR = 3_600_000;
// 2026-10-13T10:30:00Z: the hourly window starts at 2026-10-12T11:00:00Z.
const NOW = new Date("2026-10-13T10:30:00.000Z");
const HOURLY_FROM = Date.parse("2026-10-12T11:00:00.000Z");

interface Seed {
	id: string;
	name?: string;
	state: "completed" | "failed";
	finishedOn: number;
	processedOn?: number;
	timestamp?: number;
	failedReason?: string;
	stacktrace?: string[] | null;
	attemptsMade?: number;
	delay?: number;
}

const toJob = (seed: Seed): JobLike => ({
	id: seed.id,
	name: seed.name ?? "job",
	data: {},
	opts: {},
	progress: 0,
	attemptsMade: seed.attemptsMade ?? 1,
	delay: seed.delay,
	timestamp: seed.timestamp ?? seed.finishedOn,
	processedOn: seed.processedOn ?? seed.finishedOn,
	finishedOn: seed.finishedOn,
	failedReason: seed.failedReason,
	stacktrace: seed.stacktrace ?? null,
	returnvalue: null,
	getState: async () => seed.state,
	retry: async () => {},
	promote: async () => {},
	remove: async () => {},
});

interface FakeQueue extends QueueLike {
	inFlight: { max: number };
	getJobsCalls: number;
}

interface FakePipeline {
	zcount(key: string, min: number | string, max: number | string): FakePipeline;
	exec(): Promise<[Error | null, unknown][]>;
}

/** A queue whose sorted sets answer `ZREVRANGEBYSCORE` and pipelined `ZCOUNT`s like Redis, scored by `finishedOn`. */
const fakeQueue = (
	name: string,
	seeds: readonly Seed[],
	options: { client?: "rejects" | "without-zset" } = {},
): FakeQueue => {
	const jobs = new Map(seeds.map((seed) => [seed.id, toJob(seed)]));
	const inFlight = { current: 0, max: 0 };
	const stateOf = (key: string) => key.split(":").at(-1);
	const redis: RedisLike & { pipeline(): FakePipeline } = {
		zrevrangebyscore: async (key, max, min, ...args) => {
			const limit = args.indexOf("LIMIT");
			const offset = limit >= 0 ? Number(args[limit + 1]) : 0;
			const count = limit >= 0 ? Number(args[limit + 2]) : Infinity;
			const rows = seeds
				.filter(
					(seed) =>
						seed.state === stateOf(key) &&
						seed.finishedOn >= Number(min) &&
						seed.finishedOn <= Number(max),
				)
				.sort((a, b) => b.finishedOn - a.finishedOn)
				.slice(offset, offset + count);
			return args.includes("WITHSCORES")
				? rows.flatMap((row) => [row.id, String(row.finishedOn)])
				: rows.map((row) => row.id);
		},
		pipeline: () => {
			const replies: [Error | null, unknown][] = [];
			const pipeline: FakePipeline = {
				zcount: (key, min, max) => {
					const exclusive = String(max).startsWith("(");
					const top = Number(exclusive ? String(max).slice(1) : max);
					const count = seeds.filter(
						(seed) =>
							seed.state === stateOf(key) &&
							seed.finishedOn >= Number(min) &&
							(exclusive ? seed.finishedOn < top : seed.finishedOn <= top),
					).length;
					replies.push([null, count]);
					return pipeline;
				},
				exec: async () => replies,
			};
			return pipeline;
		},
	};
	const queue: FakeQueue = {
		name,
		inFlight,
		getJobsCalls: 0,
		toKey: (type) => `bull:${name}:${type}`,
		get client() {
			if (options.client === "rejects")
				return Promise.reject(new Error("client unavailable"));
			return Promise.resolve(options.client === "without-zset" ? {} : redis);
		},
		getJob: async (id) => {
			inFlight.current += 1;
			inFlight.max = Math.max(inFlight.max, inFlight.current);
			await Promise.resolve();
			inFlight.current -= 1;
			return jobs.get(id);
		},
		getJobs: async (types, start = 0, end = -1) => {
			queue.getJobsCalls += 1;
			const wanted = Array.isArray(types) ? types : [types];
			const rows = seeds
				.filter((seed) => wanted.includes(seed.state))
				.sort((a, b) => b.finishedOn - a.finishedOn);
			return rows.slice(start, end < 0 ? undefined : end + 1).map(toJob);
		},
		getJobCounts: async () => ({}),
		isPaused: async () => false,
		getWorkersCount: async () => 0,
		getJobLogs: async () => ({ logs: [], count: 0 }),
		getJobSchedulers: async () => [],
		pause: async () => {},
		resume: async () => {},
		clean: async () => [],
		add: async () => ({}),
	};
	return queue;
};

const asQueues = (...queues: QueueLike[]): JobsQueue[] =>
	queues.map((queue) => ({ key: queue.name, queue }));

describe("percentile", () => {
	it("returns null for no values", () => {
		expect(percentile([], 95)).toBeNull();
	});

	it("uses the nearest rank and ignores input order", () => {
		const values = Array.from({ length: 100 }, (_, index) => 100 - index);
		expect(percentile(values, 50)).toBe(50);
		expect(percentile(values, 95)).toBe(95);
		expect(percentile(values, 100)).toBe(100);
		expect(percentile(values, 0)).toBe(1);
		expect(percentile([7], 95)).toBe(7);
		expect(percentile([10, 20], 50)).toBe(10);
	});
});

describe("errorClassOf", () => {
	it("reads the class from the newest stack's first line", () => {
		expect(
			errorClassOf(
				[
					"Error: old\n    at a (x.ts:1:1)",
					"TypeError: x is undefined\n    at b (y.ts:2:2)",
				],
				"x is undefined",
			),
		).toBe("TypeError");
		expect(
			errorClassOf(
				["UnrecoverableError: card declined\n    at c"],
				"card declined",
			),
		).toBe("UnrecoverableError");
		expect(
			errorClassOf(["TypeError [ERR_INVALID_ARG_TYPE]: bad arg"], "bad arg"),
		).toBe("TypeError");
		expect(errorClassOf(["Error\n    at d"], "")).toBe("Error");
	});

	it("falls back to an error-like prefix on the reason, else Error", () => {
		expect(errorClassOf(null, "RangeError: out of range")).toBe("RangeError");
		expect(errorClassOf([], "HTTP 503: upstream down")).toBe("Error");
		expect(errorClassOf(["    at only frames"], "Invoice: missing")).toBe(
			"Error",
		);
		expect(errorClassOf(undefined, undefined)).toBe("Error");
	});
});

describe("maskMessage and fingerprint", () => {
	const group = (message: string, errorClass = "Error") =>
		fingerprint(errorClass, maskMessage(message));

	it("masks Senly ids so the same failure groups together", () => {
		expect(maskMessage("Invoice inv_123 not found")).toBe(
			"Invoice inv_<id> not found",
		);
		expect(group("Invoice inv_123 not found")).toBe(
			group("Invoice inv_456 not found"),
		);
		expect(
			maskMessage("Customer cus_0192f1a2-7b3c-7d4e-8f90-a1b2c3d4e5f6 is gone"),
		).toBe("Customer cus_<id> is gone");
		expect(maskMessage("sub_sched_9fA2 expired")).toBe(
			"sub_sched_<id> expired",
		);
		expect(maskMessage("missing user_id field")).toBe("missing user_id field");
	});

	it("masks uuids, hex, numbers, quoted values and urls", () => {
		expect(maskMessage("row 0192f1a2-7b3c-7d4e-8f90-a1b2c3d4e5f6 locked")).toBe(
			"row <uuid> locked",
		);
		expect(maskMessage("commit deadbeef1234 at 0x1f")).toBe(
			"commit <hex> at <hex>",
		);
		expect(maskMessage("retry 3 of 5 after 1.5s, 30000ms")).toBe(
			"retry <n> of <n> after <n>s, <n>ms",
		);
		expect(maskMessage("base64 decode failed in v2")).toBe(
			"base64 decode failed in v2",
		);
		expect(maskMessage('field "amount" can\'t be negative')).toBe(
			'field "…" can\'t be negative',
		);
		expect(maskMessage("fetch https://api.example.com/v1/x?id=9 failed")).toBe(
			"fetch <url> failed",
		);
		expect(maskMessage("  spread\n over   lines ")).toBe("spread over lines");
	});

	it("keeps HTTP status codes apart", () => {
		expect(maskMessage("HTTP 503: upstream unavailable after 30000ms")).toBe(
			"HTTP 503: upstream unavailable after <n>ms",
		);
		expect(maskMessage("Request failed with status code 404")).toBe(
			"Request failed with status code 404",
		);
		expect(group("HTTP 503: upstream unavailable")).not.toBe(
			group("HTTP 404: upstream unavailable"),
		);
		expect(maskMessage("amount 404 too large")).toBe("amount <n> too large");
	});

	it("reads an HTML error page as its text and keeps its status line", () => {
		expect(
			maskMessage(
				"HTTP 502: <html><head><title>502 Bad Gateway</title></head><body><center><h1>502 Bad Gateway</h1></center><hr><center>nginx</center></body></html>",
			),
		).toBe("HTTP 502: 502 Bad Gateway 502 Bad Gateway nginx");
		expect(maskMessage("Expected <string> but got 42")).toBe(
			"Expected <string> but got <n>",
		);
	});

	it("separates groups by error class", () => {
		expect(group("boom", "TypeError")).not.toBe(group("boom", "Error"));
	});
});

describe("readHourly", () => {
	it("puts boundary jobs in the right hourly bucket and drops older ones", async () => {
		const queue = fakeQueue("senly-payment", [
			{ id: "before", state: "completed", finishedOn: HOURLY_FROM - 1 },
			{ id: "first", state: "completed", finishedOn: HOURLY_FROM },
			{ id: "second", state: "failed", finishedOn: HOURLY_FROM + HOUR },
			{
				id: "end-of-first",
				state: "completed",
				finishedOn: HOURLY_FROM + HOUR - 1,
			},
			{ id: "now", state: "failed", finishedOn: NOW.getTime() },
			{ id: "future", state: "completed", finishedOn: NOW.getTime() + 1 },
		]);
		const hourly = await readHourly(asQueues(queue), NOW);
		const buckets = hourly.get("senly-payment");
		expect(buckets).toHaveLength(24);
		expect(buckets?.[0]).toEqual({ completed: 2, failed: 0 });
		expect(buckets?.[1]).toEqual({ completed: 0, failed: 1 });
		expect(buckets?.[23]).toEqual({ completed: 0, failed: 1 });
		const total = buckets?.reduce(
			(sum, bucket) => sum + bucket.completed + bucket.failed,
			0,
		);
		expect(total).toBe(4);
		expect(queue.inFlight.max).toBe(0);
	});
});

describe("readActivity", () => {
	it("returns 42 four-hour buckets aligned to the clock", async () => {
		const from = Date.parse("2026-10-06T12:00:00.000Z");
		const queue = fakeQueue("senly-email", [
			{ id: "edge", state: "completed", finishedOn: from },
			{
				id: "late",
				state: "failed",
				finishedOn: Date.parse("2026-10-13T09:00:00.000Z"),
			},
			{ id: "old", state: "completed", finishedOn: from - 1 },
		]);
		const activity = jobsActivitySchema.parse(
			await readActivity(asQueues(queue), NOW),
		);
		expect(activity.bucketMs).toBe(4 * HOUR);
		expect(activity.buckets).toHaveLength(42);
		expect(activity.from).toBe("2026-10-06T12:00:00.000Z");
		expect(activity.to).toBe(NOW.toISOString());
		expect(activity.buckets[0]).toEqual({
			start: activity.from,
			completed: 1,
			failed: 0,
		});
		expect(activity.buckets[41]).toEqual({
			start: "2026-10-13T08:00:00.000Z",
			completed: 0,
			failed: 1,
		});
		expect(activity.sampled).toBe(false);
	});

	it("keeps only the series a completed or failed state names", async () => {
		const queue = fakeQueue("senly-email", [
			{
				id: "done",
				state: "completed",
				finishedOn: Date.parse("2026-10-13T09:00:00.000Z"),
			},
			{
				id: "broke",
				state: "failed",
				finishedOn: Date.parse("2026-10-13T09:30:00.000Z"),
			},
		]);
		const last = async (state?: JobListState) =>
			(await readActivity(asQueues(queue), NOW, state)).buckets[41];
		expect(await last("failed")).toMatchObject({ completed: 0, failed: 1 });
		expect(await last("completed")).toMatchObject({ completed: 1, failed: 0 });
		expect(await last("active")).toMatchObject({ completed: 1, failed: 1 });
		expect(await last()).toMatchObject({ completed: 1, failed: 1 });
	});

	const busy = (length: number): Seed[] =>
		Array.from({ length }, (_, index) => ({
			id: String(index),
			state: "completed",
			finishedOn: NOW.getTime() - index * 1000,
		}));
	const completedTotal = (activity: { buckets: { completed: number }[] }) =>
		activity.buckets.reduce((sum, bucket) => sum + bucket.completed, 0);

	it("counts every job past the cap", async () => {
		const activity = await readActivity(
			asQueues(fakeQueue("busy", busy(JOBS_SAMPLE_CAP + 5))),
			NOW,
		);
		expect(completedTotal(activity)).toBe(JOBS_SAMPLE_CAP + 5);
		expect(activity.sampled).toBe(false);
	});

	it("reports sampled only when the fallback read passes the cap", async () => {
		const over = await readActivity(
			asQueues(
				fakeQueue("busy", busy(JOBS_SAMPLE_CAP + 5), {
					client: "without-zset",
				}),
			),
			NOW,
		);
		expect(completedTotal(over)).toBe(JOBS_SAMPLE_CAP);
		expect(over.sampled).toBe(true);

		const exact = await readActivity(
			asQueues(
				fakeQueue("busy", busy(JOBS_SAMPLE_CAP), { client: "without-zset" }),
			),
			NOW,
		);
		expect(completedTotal(exact)).toBe(JOBS_SAMPLE_CAP);
		expect(exact.sampled).toBe(false);
	});
});

describe("readMetrics", () => {
	const at = (hour: number, minutes = 0) =>
		HOURLY_FROM + hour * HOUR + minutes * 60_000;

	it("summarises durations, waits, slowest jobs and failing names", async () => {
		const payment = fakeQueue("senly-payment", [
			{
				id: "p1",
				name: "process",
				state: "completed",
				timestamp: at(0),
				processedOn: at(0) + 100,
				finishedOn: at(0) + 1100,
			},
			{
				id: "p2",
				name: "process",
				state: "completed",
				timestamp: at(0),
				processedOn: at(0) + 300,
				finishedOn: at(0) + 3300,
			},
			{
				id: "p3",
				name: "process",
				state: "failed",
				timestamp: at(5),
				processedOn: at(5) + 200,
				finishedOn: at(5) + 10_200,
				failedReason: "timeout",
			},
			{
				id: "p4",
				name: "refund",
				state: "failed",
				timestamp: at(6),
				processedOn: at(6),
				finishedOn: at(6) + 500,
				failedReason: "declined",
			},
			{
				id: "p5",
				name: "refund",
				state: "failed",
				timestamp: at(7),
				processedOn: at(7),
				finishedOn: at(7) + 700,
				failedReason: "declined",
			},
		]);
		const email = fakeQueue("senly-email", [
			{
				id: "e1",
				name: "send",
				state: "completed",
				timestamp: at(23),
				processedOn: at(23),
				finishedOn: at(23) + 50,
			},
		]);
		const metrics = jobsMetricsSchema.parse(
			await readMetrics(asQueues(payment, email), NOW),
		);

		expect(metrics.from).toBe(new Date(HOURLY_FROM).toISOString());
		expect(metrics.buckets).toHaveLength(24);
		expect(metrics.buckets[0]).toMatchObject({
			completed: 2,
			failed: 0,
			avgDurationMs: 2000,
			p95DurationMs: 3000,
			avgWaitMs: 200,
		});
		expect(metrics.buckets[1]).toMatchObject({
			completed: 0,
			failed: 0,
			avgDurationMs: null,
			p95DurationMs: null,
			avgWaitMs: null,
		});
		expect(metrics.buckets[5]).toMatchObject({
			failed: 1,
			avgDurationMs: 10_000,
		});

		expect(metrics.summary).toMatchObject({
			completed: 3,
			failed: 3,
			errorRate: 0.5,
			p50DurationMs: 700,
			p95DurationMs: 10_000,
		});
		expect(metrics.summary.throughputPerHour).toBeCloseTo(6 / 23.5);
		expect(metrics.queues).toEqual([
			{
				queue: "senly-payment",
				completed: 2,
				failed: 3,
				p95DurationMs: 10_000,
			},
			{ queue: "senly-email", completed: 1, failed: 0, p95DurationMs: 50 },
		]);
		expect(metrics.slowest.map((row) => row.id)).toEqual([
			"p3",
			"p2",
			"p1",
			"p5",
			"p4",
			"e1",
		]);
		expect(metrics.slowest[0]).toEqual({
			queue: "senly-payment",
			id: "p3",
			name: "process",
			durationMs: 10_000,
			finishedAt: new Date(at(5) + 10_200).toISOString(),
		});
		expect(metrics.failingNames).toEqual([
			{
				queue: "senly-payment",
				name: "refund",
				failed: 2,
				total: 2,
				errorRate: 1,
				latest: { queue: "senly-payment", id: "p5" },
			},
			{
				queue: "senly-payment",
				name: "process",
				failed: 1,
				total: 3,
				errorRate: 1 / 3,
				latest: { queue: "senly-payment", id: "p3" },
			},
		]);
		expect(metrics.sampled).toBe(false);
	});

	it("counts wait from the end of a delay and leaves retried jobs out", async () => {
		const queue = fakeQueue("senly-webhook", [
			{
				id: "delayed",
				name: "webhook:deliver:evt_019a",
				state: "completed",
				timestamp: at(1),
				delay: 60_000,
				processedOn: at(1) + 60_400,
				finishedOn: at(1) + 61_000,
			},
			{
				id: "retried",
				name: "webhook:deliver:evt_019b",
				state: "failed",
				attemptsMade: 9,
				timestamp: at(0) - 3 * 24 * HOUR,
				processedOn: at(2),
				finishedOn: at(2) + 500,
				failedReason: "HTTP 502",
			},
		]);
		const metrics = jobsMetricsSchema.parse(
			await readMetrics(asQueues(queue), NOW),
		);
		expect(metrics.summary).toMatchObject({ avgWaitMs: 400, p95WaitMs: 400 });
		expect(metrics.buckets[2]?.avgWaitMs).toBeNull();
		expect(metrics.failingNames).toEqual([
			{
				queue: "senly-webhook",
				name: "webhook:deliver:evt_<id>",
				failed: 1,
				total: 2,
				errorRate: 0.5,
				latest: { queue: "senly-webhook", id: "retried" },
			},
		]);
	});

	it("answers an empty window with nulls", async () => {
		const metrics = jobsMetricsSchema.parse(
			await readMetrics(asQueues(fakeQueue("idle", [])), NOW),
		);
		expect(metrics.summary).toMatchObject({
			completed: 0,
			failed: 0,
			errorRate: null,
			throughputPerHour: 0,
			p95DurationMs: null,
			p95WaitMs: null,
		});
		expect(metrics.slowest).toEqual([]);
		expect(metrics.failingNames).toEqual([]);
	});

	it("loads jobs in batches of 50 and flags a window past the cap", async () => {
		const seeds: Seed[] = Array.from(
			{ length: JOBS_SAMPLE_CAP + 1 },
			(_, index) => ({
				id: `c${index}`,
				state: "completed",
				finishedOn: NOW.getTime() - index * 10,
			}),
		);
		const queue = fakeQueue("busy", seeds);
		const metrics = await readMetrics(asQueues(queue), NOW);
		expect(metrics.sampled).toBe(true);
		expect(metrics.summary.completed).toBe(JOBS_SAMPLE_CAP + 1);
		expect(queue.inFlight.max).toBe(50);
		expect(queue.getJobsCalls).toBe(0);

		const full = await readMetrics(
			asQueues(fakeQueue("full", seeds.slice(0, JOBS_SAMPLE_CAP))),
			NOW,
		);
		expect(full.sampled).toBe(false);
		expect(full.summary.completed).toBe(JOBS_SAMPLE_CAP);
	});

	it("counts the error rate exactly when completed jobs pass the cap", async () => {
		const extra = 500;
		const seeds: Seed[] = [
			...Array.from({ length: JOBS_SAMPLE_CAP + extra }, (_, index) => ({
				id: `c${index}`,
				name: "deliver",
				state: "completed" as const,
				finishedOn: NOW.getTime() - index * 10,
			})),
			...Array.from({ length: 5 }, (_, index) => ({
				id: `f${index}`,
				name: "deliver",
				state: "failed" as const,
				finishedOn: NOW.getTime() - index * 10 - 5,
			})),
		];
		const metrics = jobsMetricsSchema.parse(
			await readMetrics(asQueues(fakeQueue("busy", seeds)), NOW),
		);
		expect(metrics.summary).toMatchObject({
			completed: JOBS_SAMPLE_CAP + extra,
			failed: 5,
		});
		expect(metrics.summary.errorRate).toBeCloseTo(
			5 / (JOBS_SAMPLE_CAP + extra + 5),
		);
		expect(metrics.queues[0]).toMatchObject({
			completed: JOBS_SAMPLE_CAP + extra,
			failed: 5,
		});
		expect(
			metrics.buckets.reduce((sum, bucket) => sum + bucket.completed, 0),
		).toBe(JOBS_SAMPLE_CAP + extra);
		// The name compares failures and runs over the span the completed sample covers.
		expect(metrics.failingNames[0]).toMatchObject({
			name: "deliver",
			failed: 5,
			total: JOBS_SAMPLE_CAP + 5,
		});
	});

	it.each(["rejects", "without-zset"] as const)(
		"falls back to getJobs filtered to the window when the client %s",
		async (client) => {
			const queue = fakeQueue(
				"no-zset",
				[
					{ id: "in", state: "completed", finishedOn: at(3) },
					{ id: "out", state: "completed", finishedOn: HOURLY_FROM - 1 },
					{
						id: "bad",
						state: "failed",
						finishedOn: at(4),
						failedReason: "boom",
					},
				],
				{ client },
			);
			const metrics = jobsMetricsSchema.parse(
				await readMetrics(asQueues(queue), NOW),
			);
			// Counting and sampling each read both states through `getJobs`.
			expect(queue.getJobsCalls).toBe(4);
			expect(metrics.summary).toMatchObject({ completed: 1, failed: 1 });
			const hourly = await readHourly(asQueues(queue), NOW);
			expect(hourly.get("no-zset")?.[3]).toEqual({ completed: 1, failed: 0 });
		},
	);
});

describe("readErrors", () => {
	it("groups failures by class and masked message, largest first", async () => {
		const at = (hour: number) => HOURLY_FROM + hour * HOUR + 1000;
		const stack = (header: string) => [
			`${header}\n    at handler (worker.ts:10:5)`,
		];
		const invoice = fakeQueue("senly-invoice", [
			{
				id: "i1",
				name: "finalize",
				state: "failed",
				finishedOn: at(1),
				failedReason: "Invoice in_111 not found",
				stacktrace: stack("Error: Invoice in_111 not found"),
			},
			{
				id: "i2",
				name: "finalize",
				state: "failed",
				finishedOn: at(20),
				failedReason: "Invoice in_222 not found",
				stacktrace: stack("Error: Invoice in_222 not found"),
			},
			{
				id: "i3",
				name: "pay",
				state: "failed",
				finishedOn: at(20),
				failedReason: "HTTP 503: upstream",
				stacktrace: stack("Error: HTTP 503: upstream"),
			},
			{ id: "ok", name: "pay", state: "completed", finishedOn: at(2) },
			{
				id: "old",
				name: "pay",
				state: "failed",
				finishedOn: HOURLY_FROM - 1,
				failedReason: "Invoice in_9 not found",
			},
		]);
		const payment = fakeQueue("senly-payment", [
			{
				id: "p1",
				name: "process",
				state: "failed",
				finishedOn: at(10),
				failedReason: "Invoice in_333 not found",
				stacktrace: stack("Error: Invoice in_333 not found"),
			},
			{
				id: "p2",
				name: "process",
				state: "failed",
				finishedOn: at(11),
				failedReason: "x is undefined",
				stacktrace: stack("TypeError: x is undefined"),
			},
		]);
		const errors = jobErrorsSchema.parse(
			await readErrors(asQueues(invoice, payment), NOW),
		);

		expect(
			errors.groups.map((group) => [
				group.errorClass,
				group.message,
				group.count,
			]),
		).toEqual([
			["Error", "Invoice in_<id> not found", 3],
			["Error", "HTTP 503: upstream", 1],
			["TypeError", "x is undefined", 1],
		]);
		const [notFound] = errors.groups;
		expect(notFound).toMatchObject({
			fingerprint: fingerprint("Error", "Invoice in_<id> not found"),
			sampleMessage: "Invoice in_222 not found",
			queues: ["senly-invoice", "senly-payment"],
			names: ["finalize", "process"],
			firstSeen: new Date(at(1)).toISOString(),
			lastSeen: new Date(at(20)).toISOString(),
			latest: { queue: "senly-invoice", id: "i2" },
		});
		expect(notFound?.hourly).toHaveLength(24);
		expect(notFound?.hourly[1]).toBe(1);
		expect(notFound?.hourly[10]).toBe(1);
		expect(notFound?.hourly[20]).toBe(1);
		expect(errors.sampled).toBe(false);
	});
});

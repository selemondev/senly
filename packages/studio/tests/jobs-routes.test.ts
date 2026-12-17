import { describe, expect, it } from "vitest";

import { createJobsLane, matchJobsRoute } from "../src/lanes/jobs";
import {
	enqueueInputSchema,
	decodeActivityQuery,
	encodeActivityQuery,
	JOBS_ACTIVITY_PATH,
	JOBS_BULK_PATH,
	JOBS_ENQUEUE_PATH,
	JOBS_ERRORS_PATH,
	JOBS_LANE_BASE,
	JOBS_METRICS_PATH,
	JOBS_OVERVIEW_PATH,
	JOBS_RUNS_PATH,
	JOBS_SCHEDULERS_PATH,
	jobPath,
	jobsQueuePath,
	schedulerRunPath,
} from "../src/lanes/jobs/contract";
import type { JobLike, QueueLike } from "../src/lanes/jobs/queue-like";
import { resolveJobsQueues } from "../src/lanes/jobs/queues";
import { parseRunSearch, payloadFieldMatches } from "../src/lanes/jobs/read";
import { fitsWriteBody, parseWriteJson } from "../src/lanes/write-json";

const QUEUE = "senly-payment-process";
const ID = "repeat:payment-status-poll:1700000000000/x";

describe("matchJobsRoute", () => {
	it.each([
		["GET", JOBS_OVERVIEW_PATH, "overview.read", {}],
		["GET", JOBS_RUNS_PATH, "runs.list", {}],
		["GET", JOBS_ACTIVITY_PATH, "activity.read", {}],
		["GET", JOBS_METRICS_PATH, "metrics.read", {}],
		["GET", JOBS_ERRORS_PATH, "errors.read", {}],
		["GET", JOBS_SCHEDULERS_PATH, "schedulers.list", {}],
		[
			"POST",
			schedulerRunPath(QUEUE, "payment-status-poll"),
			"schedulers.run",
			{ queue: QUEUE, key: "payment-status-poll" },
		],
		["GET", jobPath(QUEUE, ID), "job.get", { queue: QUEUE, id: ID }],
		["GET", `${jobPath(QUEUE, ID)}/logs`, "job.logs", { queue: QUEUE, id: ID }],
		[
			"POST",
			`${jobPath(QUEUE, ID)}/retry`,
			"job.retry",
			{ queue: QUEUE, id: ID },
		],
		[
			"POST",
			`${jobPath(QUEUE, ID)}/promote`,
			"job.promote",
			{ queue: QUEUE, id: ID },
		],
		["DELETE", jobPath(QUEUE, ID), "job.remove", { queue: QUEUE, id: ID }],
		["POST", `${jobsQueuePath(QUEUE)}/pause`, "queue.pause", { queue: QUEUE }],
		[
			"POST",
			`${jobsQueuePath(QUEUE)}/resume`,
			"queue.resume",
			{ queue: QUEUE },
		],
		["POST", `${jobsQueuePath(QUEUE)}/clean`, "queue.clean", { queue: QUEUE }],
		["POST", JOBS_ENQUEUE_PATH, "jobs.enqueue", {}],
		["POST", JOBS_BULK_PATH, "jobs.bulk", {}],
	])("%s %s → %s", (method, path, op, params) => {
		const match = matchJobsRoute(method, new URL(path, "http://x").pathname);
		expect(match).toMatchObject({ ok: true, route: { op }, params });
	});

	it("answers 405 with the methods a path takes", () => {
		expect(matchJobsRoute("PUT", jobPath(QUEUE, "1"))).toEqual({
			ok: false,
			reason: "method_not_allowed",
			allow: ["GET", "DELETE"],
		});
		expect(matchJobsRoute("POST", JOBS_OVERVIEW_PATH)).toEqual({
			ok: false,
			reason: "method_not_allowed",
			allow: ["GET"],
		});
	});

	it("answers unknown_route for paths outside the table", () => {
		for (const path of [
			JOBS_LANE_BASE,
			`${JOBS_LANE_BASE}/`,
			`${JOBS_LANE_BASE}/nothing`,
			`${jobsQueuePath(QUEUE)}/jobs/`,
			`${jobPath(QUEUE, "1")}/logs/extra`,
			`${jobsQueuePath(QUEUE)}/jobs/%E0%A4%A`,
		]) {
			expect(matchJobsRoute("GET", path)).toEqual({
				ok: false,
				reason: "unknown_route",
			});
		}
	});
});

describe("run search", () => {
	it("splits field tokens from free text like the shell's chips", () => {
		expect(
			parseRunSearch(
				'Declined customer_id:cus_1 data.reason:"card expired" a:b:c "Bad Gateway"',
			),
		).toEqual({
			words: ["declined", "bad gateway"],
			fields: [
				{ path: ["customer_id"], value: "cus_1", text: "customer_id:cus_1" },
				{
					path: ["data", "reason"],
					value: "card expired",
					text: 'data.reason:"card expired"',
				},
				{ path: ["a"], value: "b:c", text: "a:b:c" },
			],
		});
	});

	it("matches a payload field at any depth by equality", () => {
		const data = {
			type: "callback",
			data: { amount: 100, nested: [{ invoice_id: "inv_1", paid: true }] },
		};
		expect(payloadFieldMatches(data, ["invoice_id"], "inv_1")).toBe(true);
		expect(payloadFieldMatches(data, ["invoice_id"], "inv")).toBe(false);
		expect(payloadFieldMatches(data, ["amount"], "100")).toBe(true);
		expect(payloadFieldMatches(data, ["paid"], "true")).toBe(true);
		expect(payloadFieldMatches(data, ["data", "amount"], "100")).toBe(true);
		expect(payloadFieldMatches(data, ["nested"], "inv_1")).toBe(false);
	});
});

describe("resolveJobsQueues", () => {
	it("refuses a queue shaped like the browser demo's bullmq stub", async () => {
		const stub = {
			name: "senly-payment-process",
			add: async () => ({ id: "1" }),
			getJob: async () => null,
			getJobs: async () => [],
			getJobCounts: async () => ({}),
			close: async () => {},
		};
		expect(
			await resolveJobsQueues({ $queues: Promise.resolve({ payment: stub }) }),
		).toBeNull();
	});

	it("answers null for an instance without queues", async () => {
		expect(await resolveJobsQueues({})).toBeNull();
		expect(
			await resolveJobsQueues({ $queues: Promise.resolve(undefined) }),
		).toBeNull();
	});
});
describe("activity query", () => {
	it("round-trips a queue and state, and leaves both out when unset", () => {
		const query = { queue: QUEUE, state: "failed" } as const;
		const encoded = encodeActivityQuery(query);
		expect(encoded).toBe(`queue=${QUEUE}&state=failed`);
		expect(decodeActivityQuery(new URLSearchParams(encoded))).toMatchObject({
			success: true,
			data: query,
		});
		expect(encodeActivityQuery({})).toBe("");
		expect(decodeActivityQuery(new URLSearchParams())).toMatchObject({
			success: true,
			data: {},
		});
	});

	it("refuses an unknown state and an empty queue", () => {
		for (const search of ["state=finished", "state=unknown", "queue="]) {
			expect(decodeActivityQuery(new URLSearchParams(search)).success).toBe(
				false,
			);
		}
	});
});

describe("createJobsLane", () => {
	it("answers a Redis failure as read_failed, keeping jobs_unavailable for a missing setup", async () => {
		const down = (): Promise<never> =>
			Promise.reject(new Error("connect ECONNREFUSED 127.0.0.1:6379"));
		const queue: QueueLike = {
			name: QUEUE,
			getBackend: () => ({
				get client() {
					return down();
				},
			}),
			toKey: (type) => `bull:${QUEUE}:${type}`,
			getJob: down,
			getJobs: down,
			getJobCounts: down,
			isPaused: down,
			getWorkersCount: down,
			getJobLogs: down,
			getJobSchedulers: down,
			pause: down,
			resume: down,
			clean: down,
			add: down,
		};
		const lane = createJobsLane({
			queuesPromise: Promise.resolve([{ key: "payment", queue }]),
		});
		await expect(lane.overview()).rejects.toMatchObject({
			code: "read_failed",
		});

		const empty = createJobsLane({ queuesPromise: Promise.resolve(null) });
		await expect(empty.overview()).rejects.toMatchObject({
			code: "jobs_unavailable",
		});
	});

	it("answers a retry whose job a worker finished and removed with the re-queued detail", async () => {
		let removed = false;
		const unused = (): Promise<never> =>
			Promise.reject(new Error("not used by this test"));
		const job: JobLike = {
			id: "pay-1",
			name: "payment:initiate",
			data: { type: "payment_initiation" },
			opts: { attempts: 3 },
			progress: 0,
			attemptsMade: 3,
			timestamp: Date.parse("2026-10-13T10:00:00.000Z"),
			processedOn: Date.parse("2026-10-13T10:00:01.000Z"),
			finishedOn: Date.parse("2026-10-13T10:00:02.000Z"),
			failedReason: "Provider unavailable.",
			stacktrace: ["Error: Provider unavailable."],
			returnvalue: null,
			getState: () => Promise.resolve("failed"),
			retry: () => {
				removed = true;
				return Promise.resolve();
			},
			promote: unused,
			remove: unused,
		};
		const queue: QueueLike = {
			name: QUEUE,
			getBackend: () => ({
				get client() {
					return unused();
				},
			}),
			toKey: (type) => `bull:${QUEUE}:${type}`,
			getJob: () => Promise.resolve(removed ? undefined : job),
			getJobs: unused,
			getJobCounts: unused,
			isPaused: unused,
			getWorkersCount: unused,
			getJobLogs: () => Promise.resolve({ logs: [], count: 0 }),
			getJobSchedulers: unused,
			pause: unused,
			resume: unused,
			clean: unused,
			add: unused,
		};
		const lane = createJobsLane({
			queuesPromise: Promise.resolve([{ key: "payment", queue }]),
		});

		expect(await lane.retry({ queue: QUEUE, id: "pay-1" })).toMatchObject({
			id: "pay-1",
			state: "waiting",
			attemptsMade: 3,
			processedAt: null,
			finishedAt: null,
			failedReason: null,
		});
	});
});

describe("Studio write validation", () => {
	it("checks UTF-8 request size and refuses values that cannot safely round-trip", () => {
		expect(fitsWriteBody("a".repeat(65536))).toBe(true);
		expect(fitsWriteBody("é".repeat(32769))).toBe(false);
		expect(parseWriteJson('{"data":{"items":[true,null,1.25]}}').ok).toBe(true);
		expect(parseWriteJson('{"amount":1e400}').ok).toBe(false);
		expect(parseWriteJson('{"data":{"__proto__":"value"}}').ok).toBe(false);
		expect(parseWriteJson("[".repeat(65) + "0" + "]".repeat(65)).ok).toBe(
			false,
		);
	});
	it("rejects invalid dates and empty queues at the connector", () => {
		const job = { queue: QUEUE, name: "follow-up", data: {} };
		expect(enqueueInputSchema.safeParse({ ...job, delayMs: 250 }).success).toBe(
			true,
		);
		expect(
			enqueueInputSchema.safeParse({ ...job, delayMs: Number.MAX_SAFE_INTEGER })
				.success,
		).toBe(false);
		expect(enqueueInputSchema.safeParse({ ...job, queue: "  " }).success).toBe(
			false,
		);
	});
});

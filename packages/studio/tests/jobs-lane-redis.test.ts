// Paging, search and the guard are socket facts over real BullMQ data, so these cases boot a connector on real Redis.
import { createRequire } from "node:module";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type * as z from "zod";

import { createQueues } from "@/core/queue/queues/queue.config";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

import {
	createJobsLane,
	jobsRoutes,
	resolveJobsQueues,
} from "../src/lanes/jobs";
import type {
	ActivityQuery,
	RunListQueryInput,
	RunRow,
} from "../src/lanes/jobs/contract";
import {
	encodeActivityQuery,
	encodeRunListQuery,
	JOBS_ACTIVITY_PATH,
	JOBS_ENQUEUE_PATH,
	JOBS_ERRORS_PATH,
	JOBS_METRICS_PATH,
	JOBS_OVERVIEW_PATH,
	JOBS_RUNS_PATH,
	JOBS_SCHEDULERS_PATH,
	jobDetailSchema,
	jobErrorsSchema,
	jobLogsSchema,
	jobPath,
	jobRefSchema,
	jobSchedulersSchema,
	jobsActivitySchema,
	jobsErrorSchema,
	jobsMetricsSchema,
	jobsOverviewSchema,
	runListSchema,
} from "../src/lanes/jobs/contract";
import { buildHandshake, startStudioConnector } from "../src/server/connector";
import { generatePairingToken } from "../src/server/security";
import { bootOnFreePort } from "./support/free-port";

type WorkerEvent = "completed" | "failed";
interface TestWorker {
	on(event: WorkerEvent, listener: () => void): void;
	close(): Promise<void>;
}
type WorkerClass = new (
	name: string,
	processor: (job: { data: { fail?: boolean } }) => Promise<void>,
	opts: { connection: TestRedis["connection"] },
) => TestWorker;

// Studio does not depend on bullmq; the worker that finishes jobs comes from @senly/core's copy.
// SAFETY: `Worker` is bullmq's class, whose constructor and events are a superset of `WorkerClass`.
const { Worker } = createRequire(
	new URL("../../senly/package.json", import.meta.url),
)("bullmq") as { Worker: WorkerClass };

const skip = redisUnavailableReason();

const PAYMENT_JOBS = 8;
const FAILING = new Set([1, 4, 6]);
const WEBHOOK_WAITING = 6;
const SCHEDULER_KEY = "studio-test-poll";

describe.skipIf(skip !== null)("jobs lane over real Redis", () => {
	let redis: TestRedis;
	let queues: InternalQueues;
	const stops: Array<() => Promise<void>> = [];
	const token = generatePairingToken();
	let url = "";
	let readOnlyUrl = "";
	let missingUrl = "";
	const paymentIds: string[] = [];
	const webhookIds: string[] = [];
	const delayedIds: string[] = [];
	let failedId = "";
	let loggedId = "";

	const boot = async (input: {
		readOnly: boolean;
		withQueues: boolean;
		queues?: InternalQueues;
	}): Promise<string> => {
		const lane = createJobsLane({
			queuesPromise: resolveJobsQueues(
				input.withQueues
					? { $queues: Promise.resolve({ ...(input.queues ?? queues) }) }
					: {},
			),
		});
		const server = await bootOnFreePort((port) =>
			startStudioConnector({
				port,
				token,
				handshake: buildHandshake({
					connectorVersion: "0.0.0",
					apiVersion: "2026-08-27",
					appName: "jobs-lane-test",
					nodeEnv: "development",
					readOnly: input.readOnly,
				}),
				jobs: jobsRoutes(lane),
			}),
		);
		stops.push(server.stop);
		return server.url;
	};

	const call = async <T>(
		schema: z.ZodType<T>,
		path: string,
		init: { method?: string; body?: unknown; base?: string } = {},
	): Promise<{ status: number; body: T }> => {
		const response = await fetch(`${init.base ?? url}${path}`, {
			method: init.method ?? "GET",
			headers: { "x-studio-token": token, "content-type": "application/json" },
			body: init.body === undefined ? undefined : JSON.stringify(init.body),
		});
		const json: unknown = await response.json();
		const parsed = schema.safeParse(json);
		if (!parsed.success) {
			throw new Error(
				`${path} answered ${response.status} ${JSON.stringify(json)}: ${parsed.error.message}`,
			);
		}
		return { status: response.status, body: parsed.data };
	};

	const runs = (query: RunListQueryInput) =>
		call(runListSchema, `${JOBS_RUNS_PATH}?${encodeRunListQuery(query)}`);

	beforeAll(async () => {
		redis = await createTestRedis();
		queues = createQueues({ connection: redis.connection, prefix: "senly" });

		for (let index = 0; index < WEBHOOK_WAITING; index++) {
			const job = await queues.webhook.add(
				`webhook:deliver:evt_${index}`,
				{ type: "delivery", data: { delivery_id: `whd_${index}` } },
				{ attempts: 1 },
			);
			webhookIds.push(job.id ?? "");
		}
		for (const delay of [120_000, 60_000]) {
			const job = await queues.webhook.add(
				"webhook:reconcile",
				{ type: "reconcile_pending" },
				{ delay },
			);
			delayedIds.push(job.id ?? "");
		}

		for (let index = 0; index < PAYMENT_JOBS; index++) {
			const job = await queues.payment.add(
				"payment:callback:mpesa",
				{
					type: "callback",
					fail: FAILING.has(index),
					data: { customer_id: `cus_${index}`, amount: 100 + index },
				},
				{ attempts: 1 },
			);
			paymentIds.push(job.id ?? "");
			if (index === 1) failedId = job.id ?? "";
			if (index === 2) {
				loggedId = job.id ?? "";
				await queues.payment
					.getJob(loggedId)
					.then((stored) => stored?.log("charged the customer"));
			}
		}
		await queues.payment.upsertJobScheduler(
			SCHEDULER_KEY,
			{ every: 60_000 },
			{ name: "poll-stuck-payments", data: { type: "status_poll" } },
		);

		const worker = new Worker(
			queues.payment.name,
			async (job) => {
				if (job.data.fail === true) throw new Error("card declined");
			},
			{ connection: redis.connection },
		);
		const { promise, resolve } = Promise.withResolvers<void>();
		let finished = 0;
		const settle = (): void => {
			finished += 1;
			if (finished === PAYMENT_JOBS + 1) resolve();
		};
		worker.on("completed", settle);
		worker.on("failed", settle);
		await promise;
		await worker.close();

		url = await boot({ readOnly: false, withQueues: true });
		readOnlyUrl = await boot({ readOnly: true, withQueues: true });
		missingUrl = await boot({ readOnly: false, withQueues: false });
	}, 60_000);

	afterAll(async () => {
		await Promise.all(stops.map((stop) => stop()));
		await Promise.all(
			Object.values(queues ?? {}).map((queue) => queue?.close()),
		);
		await redis?.teardown();
	});

	it("reports per-queue counts and totals", async () => {
		const { status, body } = await call(jobsOverviewSchema, JOBS_OVERVIEW_PATH);
		expect(status).toBe(200);
		const payment = body.queues.find((queue) => queue.key === "payment");
		const webhook = body.queues.find((queue) => queue.key === "webhook");
		expect(payment).toMatchObject({
			name: "senly-payment-process",
			paused: false,
			counts: {
				completed: PAYMENT_JOBS - FAILING.size + 1,
				failed: 3,
				delayed: 1,
			},
		});
		expect(webhook?.counts).toMatchObject({
			waiting: WEBHOOK_WAITING,
			delayed: 2,
		});
		expect(payment?.hourly).toHaveLength(24);
		expect(body.totals.failed).toBe(3);
		expect(body.totals.waiting).toBe(WEBHOOK_WAITING);
	});

	it("pages every run across queues once, newest first", async () => {
		const all = new Set<string>();
		for (const queue of [queues.payment, queues.webhook]) {
			for (const job of await queue.getJobs())
				all.add(`${queue.name}/${job.id}`);
		}
		expect(all.size).toBe(PAYMENT_JOBS + 2 + WEBHOOK_WAITING + 2);

		const seen: RunRow[] = [];
		let cursor: string | undefined;
		let pages = 0;
		do {
			const { status, body } = await runs({ limit: 7, cursor });
			expect(status).toBe(200);
			seen.push(...body.data);
			pages += 1;
			cursor = body.nextCursor ?? undefined;
		} while (cursor !== undefined && pages < 10);

		const keys = seen.map((row) => `${row.queue}/${row.id}`);
		expect(pages).toBe(3);
		expect(new Set(keys).size).toBe(keys.length);
		expect(new Set(keys)).toEqual(all);

		const finished = seen.filter((row) => row.finishedAt !== null);
		const times = finished.map((row) => Date.parse(row.finishedAt ?? ""));
		expect(times).toEqual([...times].sort((a, b) => b - a));
	});

	it("keeps a list's place when jobs are pushed above it between pages", async () => {
		const query = {
			queue: queues.webhook.name,
			state: "waiting",
			limit: 4,
		} as const;
		const first = await runs(query);
		expect(first.body.data.map((row) => row.id)).toEqual(
			webhookIds.slice(-4).reverse(),
		);
		const late = await queues.webhook.add("webhook:late", { type: "late" });
		await queues.webhook.add("webhook:late", { type: "late" });

		const second = await runs({
			...query,
			cursor: first.body.nextCursor ?? "",
		});
		expect(second.body.data.map((row) => row.id)).toEqual(
			webhookIds.slice(0, 2).reverse(),
		);
		expect(second.body.hasMore).toBe(false);
		await late.remove();
		await queues.webhook
			.getJobs(["wait"], 0, 0)
			.then((jobs) => jobs[0]?.remove());
	});

	it("filters runs by queue, state and payload field", async () => {
		const failed = await runs({ state: "failed" });
		expect(failed.body.data.map((row) => row.id).sort()).toEqual(
			[...FAILING].map((index) => paymentIds[index]).sort(),
		);
		expect(
			failed.body.data.every((row) => row.failedReason === "card declined"),
		).toBe(true);

		const byField = await runs({ search: "customer_id:cus_3" });
		expect(byField.body.data.map((row) => row.id)).toEqual([paymentIds[3]]);
		expect(byField.body.hasMore).toBe(false);

		const quoted = await runs({
			queue: queues.payment.name,
			search: 'amount:"105" callback',
		});
		expect(quoted.body.data.map((row) => row.id)).toEqual([paymentIds[5]]);

		const none = await runs({ queue: queues.webhook.name, search: "cus_3" });
		expect(none.body.data).toEqual([]);

		const [scheduled] = await queues.payment.getJobs(["delayed"]);
		const pastedId = await runs({ search: scheduled?.id ?? "" });
		expect(pastedId.body.data.map((row) => row.id)).toEqual([scheduled?.id]);

		const unknown = await call(
			jobsErrorSchema,
			`${JOBS_RUNS_PATH}?${encodeRunListQuery({ queue: "nope" })}`,
		);
		expect(unknown).toMatchObject({
			status: 404,
			body: { code: "unknown_queue" },
		});

		const forged = (position: unknown): string =>
			btoa(
				JSON.stringify({
					v: 1,
					s: [[queues.payment.name, "completed", position]],
				}),
			);
		for (const cursor of [
			"garbage",
			forged({ s: "abc", n: 0 }),
			forged({ o: 3 }),
		]) {
			const badCursor = await call(
				jobsErrorSchema,
				`${JOBS_RUNS_PATH}?${encodeRunListQuery({ cursor })}`,
			);
			expect(badCursor).toMatchObject({
				status: 400,
				body: { code: "invalid_query" },
			});
		}
	});

	it("keeps newer waiting jobs in a time window when an older job is promoted above them", async () => {
		const older = await queues.webhook.add(
			"webhook:old",
			{ type: "old" },
			{ delay: 600_000, timestamp: Date.now() - 60_000 },
		);
		const newer = await queues.webhook.add("webhook:new", { type: "new" });
		await older.promote();

		const { body } = await runs({
			queue: queues.webhook.name,
			state: "waiting",
			from: String(newer.timestamp),
		});
		expect(body.data.map((row) => row.id)).toEqual([newer.id]);
		await older.remove();
		await newer.remove();
	});

	it("holds an in-range run that sorts above a skipped one when the page fills", async () => {
		const isolated = createQueues({
			connection: redis.connection,
			prefix: "senly-paging",
		});
		try {
			const now = Date.now();
			const w2 = await isolated.webhook.add(
				"webhook:stale",
				{ type: "stale" },
				{ timestamp: now - 3 * 3_600_000 },
			);
			const w1 = await isolated.webhook.add(
				"webhook:recent",
				{ type: "recent" },
				{ timestamp: now - 600_000 },
			);
			const COMPLETED = 60;
			const completed = await isolated.payment.addBulk(
				Array.from({ length: COMPLETED }, (_, index) => ({
					name: "payment:callback:mpesa",
					data: { type: "callback", data: { amount: index } },
				})),
			);
			const worker = new Worker(isolated.payment.name, async () => {}, {
				connection: redis.connection,
			});
			const { promise, resolve } = Promise.withResolvers<void>();
			let finished = 0;
			worker.on("completed", () => {
				finished += 1;
				if (finished === COMPLETED) resolve();
			});
			await promise;
			await worker.close();

			const base = await boot({
				readOnly: true,
				withQueues: true,
				queues: isolated,
			});
			const seen: string[] = [];
			let cursor: string | undefined;
			let pages = 0;
			do {
				const { status, body } = await call(
					runListSchema,
					`${JOBS_RUNS_PATH}?${encodeRunListQuery({
						limit: 50,
						from: String(now - 3_600_000),
						cursor,
					})}`,
					{ base },
				);
				expect(status).toBe(200);
				seen.push(...body.data.map((row) => `${row.queue}/${row.id}`));
				pages += 1;
				cursor = body.nextCursor ?? undefined;
			} while (cursor !== undefined && pages < 10);

			const recent = `${isolated.webhook.name}/${w1.id}`;
			const expected = [
				...completed.map((job) => `${isolated.payment.name}/${job.id}`),
				recent,
			];
			expect(seen.filter((key) => key === recent)).toHaveLength(1);
			expect(new Set(seen).size).toBe(seen.length);
			expect(new Set(seen)).toEqual(new Set(expected));
			expect(seen).not.toContain(`${isolated.webhook.name}/${w2.id}`);
		} finally {
			await Promise.all(
				Object.values(isolated).map((queue) =>
					queue?.obliterate({ force: true }),
				),
			);
			await Promise.all(Object.values(isolated).map((queue) => queue?.close()));
		}
	}, 20_000);

	it("maps a job's detail and logs", async () => {
		const failed = await call(
			jobDetailSchema,
			jobPath(queues.payment.name, failedId),
		);
		expect(failed.body).toMatchObject({
			id: failedId,
			state: "failed",
			type: "callback",
			failedReason: "card declined",
			maxAttempts: 1,
			attemptsMade: 1,
		});
		expect(failed.body.stacktrace.length).toBeGreaterThan(0);
		expect(failed.body.durationMs).not.toBeNull();

		const delayed = await call(
			jobDetailSchema,
			jobPath(queues.webhook.name, delayedIds[0] ?? ""),
		);
		expect(delayed.body).toMatchObject({ state: "delayed", delayMs: 120_000 });
		expect(delayed.body.runAt).not.toBeNull();

		const logged = await call(
			jobDetailSchema,
			jobPath(queues.payment.name, loggedId),
		);
		expect(logged.body.logCount).toBe(1);
		const logs = await call(
			jobLogsSchema,
			`${jobPath(queues.payment.name, loggedId)}/logs`,
		);
		expect(logs.body).toEqual({ logs: ["charged the customer"], count: 1 });

		const missing = await call(
			jobsErrorSchema,
			jobPath(queues.payment.name, "nope"),
		);
		expect(missing).toMatchObject({
			status: 404,
			body: { code: "unknown_job" },
		});
	});

	it("lists schedulers with their last run and one-off delayed jobs soonest first", async () => {
		const { body } = await call(jobSchedulersSchema, JOBS_SCHEDULERS_PATH);
		const scheduler = body.repeatable.find(
			(entry) => entry.key === SCHEDULER_KEY,
		);
		expect(scheduler).toMatchObject({
			name: "poll-stuck-payments",
			queue: queues.payment.name,
			every: 60_000,
			pattern: null,
			lastRun: { state: "completed" },
		});
		expect(scheduler?.nextRunAt).not.toBeNull();
		expect(body.delayed.map((job) => job.id)).toEqual(
			[...delayedIds].reverse(),
		);
	});

	it("serves analytics bodies the contract accepts", async () => {
		expect((await call(jobsActivitySchema, JOBS_ACTIVITY_PATH)).status).toBe(
			200,
		);
		expect((await call(jobsMetricsSchema, JOBS_METRICS_PATH)).status).toBe(200);
		const errors = await call(jobErrorsSchema, JOBS_ERRORS_PATH);
		expect(errors.body.groups[0]?.count).toBe(3);
	});

	it("narrows activity to a queue and a finished state, counting every job", async () => {
		const activity = (query: ActivityQuery) =>
			call(
				jobsActivitySchema,
				`${JOBS_ACTIVITY_PATH}?${encodeActivityQuery(query)}`,
			);
		const totals = (body: z.infer<typeof jobsActivitySchema>) => {
			let completed = 0;
			let failed = 0;
			for (const bucket of body.buckets) {
				completed += bucket.completed;
				failed += bucket.failed;
			}
			return { completed, failed };
		};
		const served = Object.values(queues).filter((queue) => queue !== undefined);
		const all = { completed: 0, failed: 0 };
		for (const queue of served) {
			all.completed += await queue.getCompletedCount();
			all.failed += await queue.getFailedCount();
		}
		const payment = {
			completed: await queues.payment.getCompletedCount(),
			failed: await queues.payment.getFailedCount(),
		};
		expect(payment.failed).toBeGreaterThan(0);
		expect(payment.completed).toBeGreaterThan(0);

		expect(totals((await activity({})).body)).toEqual(all);
		expect(
			totals((await activity({ queue: queues.payment.name })).body),
		).toEqual(payment);
		expect(
			totals(
				(await activity({ queue: queues.payment.name, state: "failed" })).body,
			),
		).toEqual({ completed: 0, failed: payment.failed });
		expect(totals((await activity({ state: "completed" })).body)).toEqual({
			completed: all.completed,
			failed: 0,
		});
		expect(
			totals(
				(await activity({ queue: queues.payment.name, state: "waiting" })).body,
			),
		).toEqual(payment);
		expect(
			totals((await activity({ queue: queues.webhook.name })).body),
		).toEqual({
			completed: await queues.webhook.getCompletedCount(),
			failed: await queues.webhook.getFailedCount(),
		});

		const unknown = await call(
			jobsErrorSchema,
			`${JOBS_ACTIVITY_PATH}?${encodeActivityQuery({ queue: "nope" })}`,
		);
		expect(unknown).toMatchObject({
			status: 404,
			body: { code: "unknown_queue" },
		});
		const badState = await call(
			jobsErrorSchema,
			`${JOBS_ACTIVITY_PATH}?state=finished`,
		);
		expect(badState).toMatchObject({
			status: 400,
			body: { code: "invalid_query" },
		});
	});

	it("delegates writes and refuses them read-only before the body is read", async () => {
		const enqueued = await call(jobRefSchema, JOBS_ENQUEUE_PATH, {
			method: "POST",
			body: {
				queue: queues.email?.name,
				name: "email:invoice.paid",
				data: { type: "invoice.paid" },
			},
		});
		expect(enqueued.status).toBe(201);
		expect(enqueued.body.queue).toBe(queues.email?.name);

		const invalid = await call(jobsErrorSchema, JOBS_ENQUEUE_PATH, {
			method: "POST",
			body: { queue: queues.email?.name, name: "x", data: [] },
		});
		expect(invalid).toMatchObject({
			status: 400,
			body: { code: "invalid_input" },
		});

		for (const [method, path] of [
			["POST", JOBS_ENQUEUE_PATH],
			["DELETE", jobPath(queues.payment.name, failedId)],
			["POST", `${jobPath(queues.payment.name, failedId)}/retry`],
		] as const) {
			const refused = await call(jobsErrorSchema, path, {
				method,
				body: { queue: "x" },
				base: readOnlyUrl,
			});
			expect(refused).toMatchObject({
				status: 403,
				body: { code: "read_only" },
			});
		}

		const retried = await call(
			jobDetailSchema,
			`${jobPath(queues.payment.name, failedId)}/retry`,
			{ method: "POST" },
		);
		expect(retried).toMatchObject({
			status: 200,
			body: { id: failedId, state: "waiting" },
		});
	});

	it("answers jobs_unavailable when the instance has no queues", async () => {
		const missing = await call(jobsErrorSchema, JOBS_OVERVIEW_PATH, {
			base: missingUrl,
		});
		expect(missing).toMatchObject({
			status: 501,
			body: { code: "jobs_unavailable" },
		});
	});

	it("shows a scheduler's failure only while no later run has started", async () => {
		const STALE = "studio-test-stale-failure";
		const LATEST = "studio-test-latest-failure";
		await queues.invoice.upsertJobScheduler(
			STALE,
			{ every: 1_000 },
			{
				name: "check-auto-finalize",
				data: {},
				opts: { attempts: 1, removeOnComplete: true },
			},
		);
		await queues.subscription.upsertJobScheduler(
			LATEST,
			{ every: 3_600_000 },
			{ name: "check-renewals", data: { fail: true }, opts: { attempts: 1 } },
		);
		// The stale scheduler fails once, then succeeds and its success is removed; the latest one only fails.
		let staleRuns = 0;
		const settled = (count: number) => {
			const { promise, resolve } = Promise.withResolvers<void>();
			let seen = 0;
			return {
				promise,
				settle: () => {
					seen += 1;
					if (seen === count) resolve();
				},
			};
		};
		const stale = settled(2);
		const latest = settled(1);
		const staleWorker = new Worker(
			queues.invoice.name,
			async () => {
				staleRuns += 1;
				if (staleRuns === 1) throw new Error("ledger unavailable");
			},
			{ connection: redis.connection },
		);
		const latestWorker = new Worker(
			queues.subscription.name,
			async (job) => {
				if (job.data.fail === true) throw new Error("renewal failed");
			},
			{ connection: redis.connection },
		);
		for (const event of ["completed", "failed"] as const) {
			staleWorker.on(event, stale.settle);
			latestWorker.on(event, latest.settle);
		}
		try {
			await Promise.all([stale.promise, latest.promise]);
		} finally {
			await Promise.all([staleWorker.close(), latestWorker.close()]);
		}

		const { body } = await call(jobSchedulersSchema, JOBS_SCHEDULERS_PATH);
		const byKey = new Map(body.repeatable.map((entry) => [entry.key, entry]));
		expect(byKey.get(STALE)?.lastRun).toBeNull();
		expect(byKey.get(LATEST)?.lastRun).toMatchObject({ state: "failed" });

		await queues.invoice.removeJobScheduler(STALE);
		await queues.subscription.removeJobScheduler(LATEST);
	}, 20_000);
});

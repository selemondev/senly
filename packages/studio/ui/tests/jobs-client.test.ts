import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConnectorClient } from "../src/lib/connector";
import { ConnectorError } from "../src/lib/connector";
import { explainDomainError } from "../src/lib/domain-errors";
import { createJobsClient, JobsLaneError } from "../src/lib/jobs-client";
import { explainJobsError } from "../src/lib/jobs-errors";

const PAIRING = { token: "tok-abcdef0123456789", port: 4983 };

const CONNECTOR: ConnectorClient = {
	id: "4983:tok-abcd",
	baseUrl: "http://127.0.0.1:4983",
	target: "http://127.0.0.1:4983",
	handshake: () => Promise.reject(new Error("the jobs calls never handshake")),
};

const BASE = "http://127.0.0.1:4983/api/studio/jobs";
const QUEUE = "senly-payment-process";
const SCHEDULED_ID = "repeat:sweep:1760000000000";
const JOB_URL = `${BASE}/queues/${QUEUE}/jobs/${encodeURIComponent(SCHEDULED_ID)}`;
const AT = "2026-10-13T12:00:00.000Z";

const COUNTS = {
	active: 1,
	waiting: 2,
	"waiting-children": 0,
	prioritized: 0,
	delayed: 3,
	paused: 0,
	completed: 40,
	failed: 4,
};

const SUMMARY = {
	name: QUEUE,
	key: "payment",
	counts: COUNTS,
	paused: false,
	workers: 1,
};

const ROW = {
	queue: QUEUE,
	id: SCHEDULED_ID,
	name: "process",
	state: "failed",
	type: "payment.capture",
	createdAt: AT,
	processedAt: AT,
	finishedAt: AT,
	durationMs: 120,
	attemptsMade: 3,
	failedReason: "card_declined",
	repeatJobKey: null,
	maxAttempts: 3,
	runAt: null,
	testClockId: null,
	data: { type: "payment.capture", paymentIntentId: "pi_1" },
};

const DETAIL = {
	...ROW,
	data: { type: "payment.capture", paymentIntentId: "pi_1" },
	returnValue: null,
	stacktrace: ["Error: card_declined\n    at capture (src/pay.ts:10:3)"],
	maxAttempts: 3,
	progress: 0,
	runAt: null,
	waitMs: 15,
	priority: null,
	delayMs: null,
	backoff: { type: "exponential", delay: 1000 },
	parent: null,
	logCount: 2,
	options: { attempts: 3 },
};

const REF = { queue: QUEUE, id: SCHEDULED_ID };

type JsonValue =
	| string
	| number
	| boolean
	| null
	| readonly JsonValue[]
	| { readonly [key: string]: JsonValue };

const answer = (body: JsonValue, status = 200): Response =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

const rejectedError = async <T>(promise: Promise<T>): Promise<Error> => {
	try {
		await promise;
	} catch (cause) {
		if (cause instanceof Error) return cause;
		throw new Error(`expected rejection with Error, got ${String(cause)}`);
	}
	throw new Error("expected promise to reject");
};

const stubFetch = (response: Response) => {
	const calls: [string, RequestInit][] = [];
	vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
		calls.push([url, init]);
		return Promise.resolve(response.clone());
	});
	return calls;
};

const onlyCall = (calls: [string, RequestInit][]): [string, RequestInit] => {
	expect(calls).toHaveLength(1);
	const [call] = calls;
	if (call === undefined) throw new Error("the jobs client never called fetch");
	return call;
};

const client = createJobsClient(CONNECTOR, PAIRING);

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("jobs client reads", () => {
	it("encodes every run filter and sends the pairing token", async () => {
		const page = { data: [ROW], hasMore: true, nextCursor: "c2" };
		const calls = stubFetch(answer(page));

		await expect(
			client.fetchRuns({
				queue: QUEUE,
				state: "failed",
				search: 'customerId:"cus 1"',
				from: "2026-10-12T00:00:00.000Z",
				to: AT,
				limit: 25,
				cursor: "c1",
			}),
		).resolves.toEqual(page);

		const [url, init] = onlyCall(calls);
		const sent = new URL(url);
		expect(`${sent.origin}${sent.pathname}`).toBe(`${BASE}/runs`);
		expect(Object.fromEntries(sent.searchParams)).toEqual({
			queue: QUEUE,
			state: "failed",
			search: 'customerId:"cus 1"',
			from: "2026-10-12T00:00:00.000Z",
			to: AT,
			limit: "25",
			cursor: "c1",
		});
		expect(init.method).toBe("GET");
		expect(init.headers).toEqual({ "x-studio-token": PAIRING.token });
	});

	it("asks for the bare runs path when no filter is set", async () => {
		const calls = stubFetch(
			answer({ data: [], hasMore: false, nextCursor: null }),
		);
		await client.fetchRuns({});
		expect(onlyCall(calls)[0]).toBe(`${BASE}/runs`);
	});

	it("narrows activity to a queue and state", async () => {
		const calls = stubFetch(
			answer({
				from: AT,
				to: AT,
				bucketMs: 14_400_000,
				buckets: [{ start: AT, completed: 0, failed: 3 }],
				sampled: false,
			}),
		);
		await client.fetchActivity({ queue: QUEUE, state: "failed" });
		const sent = new URL(onlyCall(calls)[0]);
		expect(`${sent.origin}${sent.pathname}`).toBe(`${BASE}/activity`);
		expect(Object.fromEntries(sent.searchParams)).toEqual({
			queue: QUEUE,
			state: "failed",
		});
	});

	it.each([
		[
			"overview",
			"/overview",
			() => client.fetchOverview(),
			{
				queues: [{ ...SUMMARY, hourly: [{ completed: 4, failed: 1 }] }],
				totals: COUNTS,
				computedAt: AT,
			},
		],
		[
			"activity",
			"/activity",
			() => client.fetchActivity({}),
			{
				from: AT,
				to: AT,
				bucketMs: 14_400_000,
				buckets: [{ start: AT, completed: 3, failed: 1 }],
				sampled: false,
			},
		],
		[
			"metrics",
			"/metrics",
			() => client.fetchMetrics(),
			{
				from: AT,
				to: AT,
				buckets: [
					{
						start: AT,
						completed: 3,
						failed: 1,
						avgDurationMs: 100,
						p95DurationMs: 180,
						avgWaitMs: null,
					},
				],
				summary: {
					completed: 3,
					failed: 1,
					errorRate: 0.25,
					throughputPerHour: 4,
					avgDurationMs: 100,
					p50DurationMs: 90,
					p95DurationMs: 180,
					avgWaitMs: 12,
					p95WaitMs: 30,
				},
				queues: [{ queue: QUEUE, completed: 3, failed: 1, p95DurationMs: 180 }],
				slowest: [{ ...REF, name: "process", durationMs: 180, finishedAt: AT }],
				failingNames: [
					{
						queue: QUEUE,
						name: "process",
						failed: 1,
						total: 4,
						errorRate: 0.25,
						latest: REF,
					},
				],
				sampled: true,
			},
		],
		[
			"errors",
			"/errors",
			() => client.fetchErrors(),
			{
				from: AT,
				to: AT,
				groups: [
					{
						fingerprint: "f1",
						errorClass: "Error",
						message: "card_declined for pi_<id>",
						sampleMessage: "card_declined for pi_1",
						count: 4,
						queues: [QUEUE],
						names: ["process"],
						firstSeen: AT,
						lastSeen: AT,
						hourly: [0, 4],
						latest: REF,
					},
				],
				sampled: false,
			},
		],
		[
			"schedulers",
			"/schedulers",
			() => client.fetchSchedulers(),
			{
				repeatable: [
					{
						key: "sweep",
						name: "sweep",
						queue: QUEUE,
						every: 60_000,
						pattern: null,
						tz: null,
						nextRunAt: AT,
						lastRun: {
							id: SCHEDULED_ID,
							state: "completed",
							finishedAt: AT,
							durationMs: 30,
						},
					},
				],
				delayed: [
					{
						queue: QUEUE,
						id: "7",
						name: "process",
						type: null,
						runAt: AT,
						delayMs: 5_000,
					},
				],
			},
		],
	])("parses the %s response", async (_kind, path, call, body) => {
		const calls = stubFetch(answer(body));
		await expect(call()).resolves.toEqual(body);
		expect(onlyCall(calls)[0]).toBe(`${BASE}${path}`);
	});

	it("reads a job and its logs with the id encoded", async () => {
		const detail = stubFetch(answer(DETAIL));
		await expect(client.getJob(QUEUE, SCHEDULED_ID)).resolves.toEqual(DETAIL);
		expect(onlyCall(detail)[0]).toBe(JOB_URL);

		const logs = { logs: ["charging", "declined"], count: 2 };
		const logCalls = stubFetch(answer(logs));
		await expect(client.getJobLogs(QUEUE, SCHEDULED_ID)).resolves.toEqual(logs);
		expect(onlyCall(logCalls)[0]).toBe(`${JOB_URL}/logs`);
	});

	it("rejects a body that breaks the contract as a protocol failure", async () => {
		stubFetch(answer({ queues: "none" }));
		const error = await rejectedError(client.fetchOverview());
		expect(error).toBeInstanceOf(ConnectorError);
		expect(error).toMatchObject({ kind: "protocol" });
	});
});

describe("jobs client writes", () => {
	it.each([
		["retry", () => client.retryJob(REF), `${JOB_URL}/retry`, DETAIL],
		["promote", () => client.promoteJob(REF), `${JOB_URL}/promote`, DETAIL],
		[
			"pause",
			() => client.pauseQueue(QUEUE),
			`${BASE}/queues/${QUEUE}/pause`,
			{ ...SUMMARY, paused: true },
		],
		[
			"resume",
			() => client.resumeQueue(QUEUE),
			`${BASE}/queues/${QUEUE}/resume`,
			SUMMARY,
		],
		[
			"scheduler run",
			() => client.runScheduler(QUEUE, "sweep:daily"),
			`${BASE}/queues/${QUEUE}/schedulers/${encodeURIComponent("sweep:daily")}/run`,
			{ queue: QUEUE, id: "9" },
		],
	])("posts a %s without a body", async (_kind, call, url, body) => {
		const calls = stubFetch(answer(body, 201));
		await expect(call()).resolves.toEqual(body);
		const [sentUrl, init] = onlyCall(calls);
		expect(sentUrl).toBe(url);
		expect(init.method).toBe("POST");
		expect(init.body).toBeUndefined();
		expect(init.headers).toEqual({ "x-studio-token": PAIRING.token });
	});

	it.each([
		[
			"clean",
			() => client.cleanQueue(QUEUE, { state: "completed", graceMs: 60_000 }),
			`${BASE}/queues/${QUEUE}/clean`,
			{ state: "completed", graceMs: 60_000 },
			{ removed: 12 },
		],
		[
			"enqueue",
			() =>
				client.enqueueJob({
					queue: QUEUE,
					name: "process",
					data: { type: "payment.capture" },
					delayMs: 1_000,
				}),
			`${BASE}/enqueue`,
			{
				queue: QUEUE,
				name: "process",
				data: { type: "payment.capture" },
				delayMs: 1_000,
			},
			{ queue: QUEUE, id: "10" },
		],
		[
			"bulk",
			() => client.bulkJobs({ action: "retry", jobs: [REF] }),
			`${BASE}/bulk`,
			{ action: "retry", jobs: [REF] },
			{ succeeded: 0, failed: [{ ...REF, message: "Job is not failed." }] },
		],
	])("posts a %s with a JSON body", async (_kind, call, url, sent, body) => {
		const calls = stubFetch(answer(body));
		await expect(call()).resolves.toEqual(body);
		const [sentUrl, init] = onlyCall(calls);
		expect(sentUrl).toBe(url);
		expect(init.method).toBe("POST");
		expect(init.headers).toEqual({
			"x-studio-token": PAIRING.token,
			"content-type": "application/json",
		});
		expect(JSON.parse(String(init.body))).toEqual(sent);
	});

	it("removes a job with a bodiless DELETE", async () => {
		const removed = { ...REF, removed: true };
		const calls = stubFetch(answer(removed));
		await expect(client.removeJob(REF)).resolves.toEqual(removed);
		const [url, init] = onlyCall(calls);
		expect(url).toBe(JOB_URL);
		expect(init.method).toBe("DELETE");
		expect(init.headers).toEqual({ "x-studio-token": PAIRING.token });
	});
});

describe("jobs client errors", () => {
	it("maps a read-only refusal to a lane error with its own copy", async () => {
		stubFetch(
			answer({ code: "read_only", message: "Studio is read-only." }, 403),
		);
		const error = await rejectedError(client.retryJob(REF));

		expect(error).toBeInstanceOf(JobsLaneError);
		expect(error).toMatchObject({ code: "read_only", status: 403 });
		if (!(error instanceof JobsLaneError))
			throw new Error("expected a lane error");
		expect(explainDomainError(error)).toEqual(explainJobsError(error));
	});

	it("maps a missing queue setup to jobs_unavailable", async () => {
		stubFetch(
			answer(
				{ code: "jobs_unavailable", message: "This app has no job queues." },
				501,
			),
		);
		const error = await rejectedError(client.fetchOverview());

		expect(error).toBeInstanceOf(JobsLaneError);
		expect(error).toMatchObject({ code: "jobs_unavailable", status: 501 });
		if (!(error instanceof JobsLaneError))
			throw new Error("expected a lane error");
		expect(explainDomainError(error)).toEqual(explainJobsError(error));
	});

	it("shows the lane's sentence for refused input", async () => {
		const message = "data must be an object.";
		stubFetch(answer({ code: "invalid_input", message }, 400));
		const error = await rejectedError(
			client.enqueueJob({ queue: QUEUE, name: "process", data: {} }),
		);
		if (!(error instanceof JobsLaneError))
			throw new Error("expected a lane error");
		expect(explainDomainError(error)).toEqual(explainJobsError(error));
		expect(explainDomainError(error).body).toBe(message);
	});

	it("treats a 403 without the envelope as the origin gate", async () => {
		stubFetch(new Response("forbidden", { status: 403 }));
		const error = await rejectedError(client.fetchOverview());
		expect(error).toBeInstanceOf(ConnectorError);
		expect(error).toMatchObject({ kind: "forbidden", status: 403 });
	});

	it("maps a 401 to a stale pairing", async () => {
		stubFetch(answer({ code: "unauthorized", message: "no" }, 401));
		const error = await rejectedError(client.fetchOverview());
		expect(error).toBeInstanceOf(ConnectorError);
		expect(error).toMatchObject({ kind: "unauthorized", status: 401 });
	});
});

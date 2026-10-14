import type * as z from "zod";

import { readActivity, readErrors, readMetrics } from "./analytics";
import {
	bulkInputSchema,
	cleanInputSchema,
	decodeActivityQuery,
	decodeRunListQuery,
	enqueueInputSchema,
	JOBS_ERROR_STATUS,
	JOBS_LANE_BASE,
} from "./contract";
import type {
	ActivityQuery,
	BulkInput,
	BulkResult,
	CleanInput,
	CleanResult,
	EnqueueInput,
	JobDetail,
	JobErrors,
	JobLogs,
	JobRef,
	JobSchedulers,
	JobsActivity,
	JobsMetrics,
	JobsOp,
	JobsOverview,
	QueueSummary,
	RemovedJob,
	RunList,
	RunListQuery,
} from "./contract";
import { StudioJobsError, toJobsError } from "./errors";
import type { JobsQueue } from "./queue-like";
import {
	findQueue,
	listRuns,
	readJobDetail,
	readJobLogs,
	readOverview,
	readSchedulers,
} from "./read";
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
} from "./write";

export { JOBS_LANE_BASE } from "./contract";
export { resolveJobsQueues } from "./queues";
export type { JobsInstance } from "./queues";

export type JobsLane = {
	overview(): Promise<JobsOverview>;
	runs(query: RunListQuery): Promise<RunList>;
	activity(query: ActivityQuery): Promise<JobsActivity>;
	metrics(): Promise<JobsMetrics>;
	errors(): Promise<JobErrors>;
	schedulers(): Promise<JobSchedulers>;
	runScheduler(queue: string, key: string): Promise<JobRef>;
	job(ref: JobRef): Promise<JobDetail>;
	logs(ref: JobRef): Promise<JobLogs>;
	retry(ref: JobRef): Promise<JobDetail>;
	promote(ref: JobRef): Promise<JobDetail>;
	remove(ref: JobRef): Promise<RemovedJob>;
	pause(queue: string): Promise<QueueSummary>;
	resume(queue: string): Promise<QueueSummary>;
	clean(queue: string, input: CleanInput): Promise<CleanResult>;
	enqueue(input: EnqueueInput): Promise<JobRef>;
	bulk(input: BulkInput): Promise<BulkResult>;
};

export const createJobsLane = (input: {
	/** Resolves to `null` when the instance has no servable queues; the lane then answers `jobs_unavailable`. */
	queuesPromise: Promise<JobsQueue[] | null>;
	now?: (() => Date) | undefined;
}): JobsLane => {
	// Fold the rejection now, or a context that never boots leaves an unhandled rejection that kills the connector.
	const settled = input.queuesPromise.then(
		(queues) => ({ ok: true, queues }) as const,
		(cause: unknown) =>
			({
				ok: false,
				reason:
					(cause instanceof Error ? cause.message : String(cause ?? "")).split(
						"\n",
					)[0] ?? "unknown error",
			}) as const,
	);
	const now = input.now ?? (() => new Date());

	const queues = async (): Promise<JobsQueue[]> => {
		const result = await settled;
		if (!result.ok) {
			throw new StudioJobsError(
				"jobs_unavailable",
				`the instance's queues never booted, so no jobs can be read: ${result.reason}`,
			);
		}
		if (result.queues === null) {
			throw new StudioJobsError(
				"jobs_unavailable",
				"this instance has no BullMQ queues Studio can read.",
			);
		}
		return result.queues;
	};

	const read = async <T>(
		run: (served: JobsQueue[]) => Promise<T>,
	): Promise<T> => {
		const served = await queues();
		try {
			return await run(served);
		} catch (error) {
			throw toJobsError(error, "read_failed");
		}
	};

	const write = async <T>(
		run: (served: JobsQueue[]) => Promise<T>,
	): Promise<T> => {
		const served = await queues();
		try {
			return await run(served);
		} catch (error) {
			throw toJobsError(error, "write_failed");
		}
	};

	/**
	 * A worker may finish the job and retention remove it before the re-read, so a vanished job
	 * answers with its pre-write detail plus the change the write made.
	 */
	const writeThenRead = async (
		ref: JobRef,
		run: (served: JobsQueue[], ref: JobRef) => Promise<void>,
		change: Partial<JobDetail>,
	): Promise<JobDetail> => {
		const before = await read((served) => readJobDetail(served, ref));
		await write((served) => run(served, ref));
		try {
			return await read((served) => readJobDetail(served, ref));
		} catch (error) {
			if (error instanceof StudioJobsError && error.code === "unknown_job") {
				return { ...before, ...change };
			}
			throw error;
		}
	};

	return {
		overview: () => read((served) => readOverview(served, now())),
		runs: (query) => read((served) => listRuns(served, query)),
		activity: (query) =>
			read((served) =>
				readActivity(
					query.queue === undefined ? served : [findQueue(served, query.queue)],
					now(),
					query.state,
				),
			),
		metrics: () => read((served) => readMetrics(served, now())),
		errors: () => read((served) => readErrors(served, now())),
		schedulers: () => read(readSchedulers),
		runScheduler: (queue, key) =>
			write((served) => runSchedulerNow(served, queue, key)),
		job: (ref) => read((served) => readJobDetail(served, ref)),
		logs: (ref) => read((served) => readJobLogs(served, ref)),
		retry: (ref) =>
			writeThenRead(ref, retryJob, {
				state: "waiting",
				processedAt: null,
				finishedAt: null,
				durationMs: null,
				waitMs: null,
				failedReason: null,
				returnValue: null,
			}),
		promote: (ref) =>
			writeThenRead(ref, promoteJob, {
				state: "waiting",
				delayMs: null,
				runAt: null,
			}),
		remove: (ref) => write((served) => removeJob(served, ref)),
		pause: (queue) => write((served) => pauseQueue(served, queue)),
		resume: (queue) => write((served) => resumeQueue(served, queue)),
		clean: (queue, body) => write((served) => cleanQueue(served, queue, body)),
		enqueue: (body) => write((served) => enqueueJob(served, body)),
		bulk: (body) => write((served) => bulkJobs(served, body)),
	};
};

export type JobsRoute = {
	method: "GET" | "POST" | "DELETE";
	/** A name for the journal, not a path, so it stays true if the url changes. */
	op: JobsOp;
	/** Relative to `JOBS_LANE_BASE`; `:name` segments are captured, URI-decoded. */
	path: string;
};

export const JOBS_ROUTES: readonly JobsRoute[] = [
	{ method: "GET", op: "overview.read", path: "/overview" },
	{ method: "GET", op: "runs.list", path: "/runs" },
	{ method: "GET", op: "activity.read", path: "/activity" },
	{ method: "GET", op: "metrics.read", path: "/metrics" },
	{ method: "GET", op: "errors.read", path: "/errors" },
	{ method: "GET", op: "schedulers.list", path: "/schedulers" },
	{
		method: "POST",
		op: "schedulers.run",
		path: "/queues/:queue/schedulers/:key/run",
	},
	{ method: "GET", op: "job.get", path: "/queues/:queue/jobs/:id" },
	{ method: "GET", op: "job.logs", path: "/queues/:queue/jobs/:id/logs" },
	{ method: "POST", op: "job.retry", path: "/queues/:queue/jobs/:id/retry" },
	{
		method: "POST",
		op: "job.promote",
		path: "/queues/:queue/jobs/:id/promote",
	},
	{ method: "DELETE", op: "job.remove", path: "/queues/:queue/jobs/:id" },
	{ method: "POST", op: "queue.pause", path: "/queues/:queue/pause" },
	{ method: "POST", op: "queue.resume", path: "/queues/:queue/resume" },
	{ method: "POST", op: "queue.clean", path: "/queues/:queue/clean" },
	{ method: "POST", op: "jobs.enqueue", path: "/enqueue" },
	{ method: "POST", op: "jobs.bulk", path: "/bulk" },
];

export type JobsRouteParams = Record<string, string>;

export type JobsMatch =
	| { ok: true; route: JobsRoute; params: JobsRouteParams }
	| { ok: false; reason: "unknown_route" }
	| { ok: false; reason: "method_not_allowed"; allow: string[] };

// Segment by segment, so a captured `:id` can hold encoded slashes and colons.
const capture = (
	pattern: string,
	segments: readonly string[],
): JobsRouteParams | null => {
	const want = pattern.split("/");
	if (want.length !== segments.length) return null;
	const params: JobsRouteParams = {};
	for (const [index, segment] of want.entries()) {
		const got = segments[index] ?? "";
		if (!segment.startsWith(":")) {
			if (segment !== got) return null;
			continue;
		}
		if (got === "") return null;
		try {
			params[segment.slice(1)] = decodeURIComponent(got);
		} catch {
			return null;
		}
	}
	return params;
};

/** The verdict tells the connector whether it owes the caller a 404 or a 405. */
export const matchJobsRoute = (method: string, pathname: string): JobsMatch => {
	if (!pathname.startsWith(`${JOBS_LANE_BASE}/`)) {
		return { ok: false, reason: "unknown_route" };
	}
	const segments = pathname.slice(JOBS_LANE_BASE.length).split("/");
	const onPath = JOBS_ROUTES.flatMap((route) => {
		const params = capture(route.path, segments);
		return params === null ? [] : [{ route, params }];
	});
	if (onPath.length === 0) return { ok: false, reason: "unknown_route" };
	const hit = onPath.find((candidate) => candidate.route.method === method);
	if (hit !== undefined) return { ok: true, ...hit };
	return {
		ok: false,
		reason: "method_not_allowed",
		allow: onPath.map((candidate) => candidate.route.method),
	};
};

export type JobsRouteResult = { status: number; body: unknown };

export type JobsRouteRequest = {
	params: JobsRouteParams;
	url: URL;
	/** The parsed json body; `undefined` when none was sent. */
	body: unknown;
};

export type JobsRouteHandlers = Record<
	JobsOp,
	(request: JobsRouteRequest) => Promise<JobsRouteResult>
>;

const failure = (cause: unknown): JobsRouteResult => {
	const jobsError = toJobsError(cause);
	return {
		status: JOBS_ERROR_STATUS[jobsError.code],
		body: { code: jobsError.code, message: jobsError.message },
	};
};

const answer = async (
	run: () => Promise<unknown>,
	status = 200,
): Promise<JobsRouteResult> => {
	try {
		return { status, body: await run() };
	} catch (error) {
		return failure(error);
	}
};

/** One issue is what a caller can act on; the rest repeat the same mistake. */
const invalid = (
	code: "invalid_query" | "invalid_input",
	error: z.ZodError,
	subject: string,
): JobsRouteResult => {
	const issue = error.issues[0];
	return failure(
		new StudioJobsError(
			code,
			issue === undefined
				? `${subject} is not valid.`
				: `${issue.path.join(".") || subject}: ${issue.message}`,
		),
	);
};

const withBody = async <T>(
	schema: z.ZodType<T>,
	body: unknown,
	run: (input: T) => Promise<unknown>,
	status = 200,
): Promise<JobsRouteResult> => {
	const parsed = schema.safeParse(body);
	if (!parsed.success) return invalid("invalid_input", parsed.error, "body");
	return answer(() => run(parsed.data), status);
};

const refOf = (params: JobsRouteParams): JobRef => ({
	queue: params.queue ?? "",
	id: params.id ?? "",
});

/** Each handler parses its own input and translates its own errors; the connector only matches and serializes. */
export const jobsRoutes = (lane: JobsLane): JobsRouteHandlers => ({
	"overview.read": () => answer(() => lane.overview()),
	"runs.list": ({ url }) => {
		const parsed = decodeRunListQuery(url.searchParams);
		if (!parsed.success) {
			return Promise.resolve(invalid("invalid_query", parsed.error, "query"));
		}
		return answer(() => lane.runs(parsed.data));
	},
	"activity.read": ({ url }) => {
		const parsed = decodeActivityQuery(url.searchParams);
		if (!parsed.success) {
			return Promise.resolve(invalid("invalid_query", parsed.error, "query"));
		}
		return answer(() => lane.activity(parsed.data));
	},
	"metrics.read": () => answer(() => lane.metrics()),
	"errors.read": () => answer(() => lane.errors()),
	"schedulers.list": () => answer(() => lane.schedulers()),
	"schedulers.run": ({ params }) =>
		answer(() => lane.runScheduler(params.queue ?? "", params.key ?? ""), 201),
	"job.get": ({ params }) => answer(() => lane.job(refOf(params))),
	"job.logs": ({ params }) => answer(() => lane.logs(refOf(params))),
	"job.retry": ({ params }) => answer(() => lane.retry(refOf(params))),
	"job.promote": ({ params }) => answer(() => lane.promote(refOf(params))),
	"job.remove": ({ params }) => answer(() => lane.remove(refOf(params))),
	"queue.pause": ({ params }) => answer(() => lane.pause(params.queue ?? "")),
	"queue.resume": ({ params }) => answer(() => lane.resume(params.queue ?? "")),
	"queue.clean": ({ params, body }) =>
		withBody(cleanInputSchema, body, (input) =>
			lane.clean(params.queue ?? "", input),
		),
	"jobs.enqueue": ({ body }) =>
		withBody(enqueueInputSchema, body, (input) => lane.enqueue(input), 201),
	"jobs.bulk": ({ body }) =>
		withBody(bulkInputSchema, body, (input) => lane.bulk(input)),
});

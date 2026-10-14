import type * as z from "zod";

import {
	bulkResultSchema,
	cleanResultSchema,
	encodeActivityQuery,
	encodeRunListQuery,
	JOBS_ACTIVITY_PATH,
	JOBS_BULK_PATH,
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
	jobsActivitySchema,
	jobSchedulersSchema,
	jobsErrorSchema,
	jobsMetricsSchema,
	jobsOverviewSchema,
	jobsQueuePath,
	queueSummarySchema,
	removedJobSchema,
	runListSchema,
	schedulerRunPath,
} from "../../../src/lanes/jobs/contract";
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
	JobsActivity,
	JobSchedulers,
	JobsErrorCode,
	JobsMetrics,
	JobsOverview,
	QueueSummary,
	RemovedJob,
	RunList,
	RunListQueryInput,
} from "../../../src/lanes/jobs/contract";
import { ConnectorError } from "./connector";
import type { ConnectorClient } from "./connector";
import type { Pairing } from "./pairing";

/** The jobs lane's `{ code, message }` error body; pages branch on its code, since a demo without queues needs a different screen from a vanished job. */
export class JobsLaneError extends Error {
	readonly code: JobsErrorCode;
	readonly status: number;

	constructor(code: JobsErrorCode, message: string, status: number) {
		super(message);
		this.name = "JobsLaneError";
		this.code = code;
		this.status = status;
	}
}

export type JobsClient = {
	id: string;
	fetchOverview(signal?: AbortSignal): Promise<JobsOverview>;
	fetchRuns(query: RunListQueryInput, signal?: AbortSignal): Promise<RunList>;
	fetchActivity(
		query: ActivityQuery,
		signal?: AbortSignal,
	): Promise<JobsActivity>;
	fetchMetrics(signal?: AbortSignal): Promise<JobsMetrics>;
	fetchErrors(signal?: AbortSignal): Promise<JobErrors>;
	fetchSchedulers(signal?: AbortSignal): Promise<JobSchedulers>;
	runScheduler(queue: string, key: string): Promise<JobRef>;
	getJob(queue: string, id: string, signal?: AbortSignal): Promise<JobDetail>;
	getJobLogs(queue: string, id: string, signal?: AbortSignal): Promise<JobLogs>;
	retryJob(ref: JobRef): Promise<JobDetail>;
	promoteJob(ref: JobRef): Promise<JobDetail>;
	removeJob(ref: JobRef): Promise<RemovedJob>;
	pauseQueue(queue: string): Promise<QueueSummary>;
	resumeQueue(queue: string): Promise<QueueSummary>;
	cleanQueue(queue: string, input: CleanInput): Promise<CleanResult>;
	enqueueJob(input: EnqueueInput): Promise<JobRef>;
	bulkJobs(input: BulkInput): Promise<BulkResult>;
};

type Write = { method: "POST" | "DELETE"; body?: unknown };

export const createJobsClient = (
	client: ConnectorClient,
	pairing: Pairing,
): JobsClient => {
	const laneError = async (
		response: Response,
		path: string,
	): Promise<never> => {
		let body: unknown = null;
		try {
			body = await response.json();
		} catch {
			// A non-JSON error body is a protocol failure, handled below.
		}
		const parsed = jobsErrorSchema.safeParse(body);
		if (parsed.success) {
			throw new JobsLaneError(
				parsed.data.code,
				parsed.data.message,
				response.status,
			);
		}
		// A read-only lane also refuses a write with 403, so the envelope decides, not the status.
		if (response.status === 403) {
			throw new ConnectorError(
				"forbidden",
				"The connector rejected this page's origin.",
				403,
			);
		}
		throw new ConnectorError(
			"protocol",
			`Connector returned ${response.status} for ${path}.`,
			response.status,
		);
	};

	const request = async <T>(
		path: string,
		schema: z.ZodType<T>,
		signal: AbortSignal | undefined,
		write?: Write,
	): Promise<T> => {
		const headers: Record<string, string> = {
			"x-studio-token": pairing.token,
		};
		if (write?.body !== undefined) headers["content-type"] = "application/json";

		let response: Response;
		try {
			response = await fetch(`${client.baseUrl}${path}`, {
				method: write?.method ?? "GET",
				headers,
				body:
					write?.body === undefined ? undefined : JSON.stringify(write.body),
				signal,
			});
		} catch (error) {
			if (error instanceof DOMException && error.name === "AbortError")
				throw error;
			throw new ConnectorError(
				"unreachable",
				`No connector answered at ${client.target}.`,
			);
		}

		// The dev proxy answers 599 when the connector refused the connection.
		if (import.meta.env.DEV && response.status === 599) {
			throw new ConnectorError(
				"unreachable",
				`No connector answered at ${client.target}.`,
			);
		}
		if (response.status === 401) {
			throw new ConnectorError(
				"unauthorized",
				"The connector rejected the pairing token.",
				401,
			);
		}
		if (!response.ok) return laneError(response, path);

		const parsed = schema.safeParse(await response.json());
		if (!parsed.success) {
			throw new ConnectorError(
				"protocol",
				`The connector's ${path} response did not match the jobs lane contract.`,
			);
		}
		return parsed.data;
	};

	const post = { method: "POST" } as const;

	return {
		id: client.id,
		fetchOverview: (signal) =>
			request(JOBS_OVERVIEW_PATH, jobsOverviewSchema, signal),
		fetchRuns: (query, signal) => {
			const search = encodeRunListQuery(query);
			return request(
				search === "" ? JOBS_RUNS_PATH : `${JOBS_RUNS_PATH}?${search}`,
				runListSchema,
				signal,
			);
		},
		fetchActivity: (query, signal) => {
			const search = encodeActivityQuery(query);
			return request(
				search === "" ? JOBS_ACTIVITY_PATH : `${JOBS_ACTIVITY_PATH}?${search}`,
				jobsActivitySchema,
				signal,
			);
		},
		fetchMetrics: (signal) =>
			request(JOBS_METRICS_PATH, jobsMetricsSchema, signal),
		fetchErrors: (signal) => request(JOBS_ERRORS_PATH, jobErrorsSchema, signal),
		fetchSchedulers: (signal) =>
			request(JOBS_SCHEDULERS_PATH, jobSchedulersSchema, signal),
		runScheduler: (queue, key) =>
			request(schedulerRunPath(queue, key), jobRefSchema, undefined, post),
		getJob: (queue, id, signal) =>
			request(jobPath(queue, id), jobDetailSchema, signal),
		getJobLogs: (queue, id, signal) =>
			request(`${jobPath(queue, id)}/logs`, jobLogsSchema, signal),
		retryJob: (ref) =>
			request(
				`${jobPath(ref.queue, ref.id)}/retry`,
				jobDetailSchema,
				undefined,
				post,
			),
		promoteJob: (ref) =>
			request(
				`${jobPath(ref.queue, ref.id)}/promote`,
				jobDetailSchema,
				undefined,
				post,
			),
		removeJob: (ref) =>
			request(jobPath(ref.queue, ref.id), removedJobSchema, undefined, {
				method: "DELETE",
			}),
		pauseQueue: (queue) =>
			request(
				`${jobsQueuePath(queue)}/pause`,
				queueSummarySchema,
				undefined,
				post,
			),
		resumeQueue: (queue) =>
			request(
				`${jobsQueuePath(queue)}/resume`,
				queueSummarySchema,
				undefined,
				post,
			),
		cleanQueue: (queue, input) =>
			request(`${jobsQueuePath(queue)}/clean`, cleanResultSchema, undefined, {
				method: "POST",
				body: input,
			}),
		enqueueJob: (input) =>
			request(JOBS_ENQUEUE_PATH, jobRefSchema, undefined, {
				method: "POST",
				body: input,
			}),
		bulkJobs: (input) =>
			request(JOBS_BULK_PATH, bulkResultSchema, undefined, {
				method: "POST",
				body: input,
			}),
	};
};

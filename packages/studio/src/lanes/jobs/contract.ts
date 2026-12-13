import * as z from "zod";

export const JOBS_LANE_BASE = "/api/studio/jobs";

export const JOBS_OVERVIEW_PATH = `${JOBS_LANE_BASE}/overview`;
export const JOBS_RUNS_PATH = `${JOBS_LANE_BASE}/runs`;
export const JOBS_ACTIVITY_PATH = `${JOBS_LANE_BASE}/activity`;
export const JOBS_METRICS_PATH = `${JOBS_LANE_BASE}/metrics`;
export const JOBS_ERRORS_PATH = `${JOBS_LANE_BASE}/errors`;
export const JOBS_SCHEDULERS_PATH = `${JOBS_LANE_BASE}/schedulers`;
export const JOBS_ENQUEUE_PATH = `${JOBS_LANE_BASE}/enqueue`;
export const JOBS_BULK_PATH = `${JOBS_LANE_BASE}/bulk`;

export const jobsQueuePath = (queue: string): string =>
	`${JOBS_LANE_BASE}/queues/${encodeURIComponent(queue)}`;

export const jobPath = (queue: string, id: string): string =>
	`${jobsQueuePath(queue)}/jobs/${encodeURIComponent(id)}`;

export const schedulerRunPath = (queue: string, key: string): string =>
	`${jobsQueuePath(queue)}/schedulers/${encodeURIComponent(key)}/run`;

export const JOBS_RUN_LIMIT_MAX = 100;
export const JOBS_BULK_MAX = 500;

export const JOBS_SAMPLE_CAP = 1000;

export const jobStateSchema = z.enum([
	"active",
	"waiting",
	"waiting-children",
	"prioritized",
	"delayed",
	"paused",
	"completed",
	"failed",
	"unknown",
]);
export type JobState = z.infer<typeof jobStateSchema>;

export const jobListStateSchema = jobStateSchema.exclude(["unknown"]);
export type JobListState = z.infer<typeof jobListStateSchema>;
export const JOB_LIST_STATES = jobListStateSchema.options;

export const JOB_BACKLOG_STATES = [
	"waiting",
	"paused",
	"prioritized",
	"waiting-children",
] as const satisfies ReadonlyArray<JobListState>;

export const isBacklogState = (state: JobState): boolean =>
	JOB_BACKLOG_STATES.some((backlog) => backlog === state);

export const jobCountsSchema = z.object({
	active: z.number().int(),
	waiting: z.number().int(),
	"waiting-children": z.number().int(),
	prioritized: z.number().int(),
	delayed: z.number().int(),
	paused: z.number().int(),
	completed: z.number().int(),
	failed: z.number().int(),
});
export type JobCounts = z.infer<typeof jobCountsSchema>;

export const queueSummarySchema = z.object({
	name: z.string(),
	key: z.string(),
	counts: jobCountsSchema,
	paused: z.boolean(),
	workers: z.number().int().nullable(),
});
export type QueueSummary = z.infer<typeof queueSummarySchema>;

export const jobRefSchema = z.object({ queue: z.string(), id: z.string() });
export type JobRef = z.infer<typeof jobRefSchema>;

export const hourlyBucketSchema = z.object({
	start: z.string(),
	completed: z.number().int(),
	failed: z.number().int(),
	avgDurationMs: z.number().nullable(),
	p95DurationMs: z.number().nullable(),
	avgWaitMs: z.number().nullable(),
});
export type HourlyBucket = z.infer<typeof hourlyBucketSchema>;

export const jobsOverviewSchema = z.object({
	queues: z.array(
		queueSummarySchema.extend({
			hourly: z.array(
				z.object({ completed: z.number().int(), failed: z.number().int() }),
			),
		}),
	),
	totals: jobCountsSchema,
	computedAt: z.string(),
});
export type JobsOverview = z.infer<typeof jobsOverviewSchema>;

export const runRowSchema = z.object({
	queue: z.string(),
	id: z.string(),
	name: z.string(),
	state: jobStateSchema,
	type: z.string().nullable(),
	createdAt: z.string(),
	processedAt: z.string().nullable(),
	finishedAt: z.string().nullable(),
	durationMs: z.number().nullable(),
	attemptsMade: z.number().int(),
	failedReason: z.string().nullable(),
	repeatJobKey: z.string().nullable(),
	maxAttempts: z.number().int().nullable(),
	runAt: z.string().nullable(),
	testClockId: z.string().nullable(),
	data: z.unknown(),
});
export type RunRow = z.infer<typeof runRowSchema>;

export const runListQuerySchema = z.object({
	queue: z.string().min(1).optional(),
	state: jobListStateSchema.optional(),
	search: z.string().trim().max(500).optional(),
	from: z.string().optional(),
	to: z.string().optional(),
	limit: z.number().int().min(1).max(JOBS_RUN_LIMIT_MAX).default(50),
	cursor: z.string().min(1).optional(),
});
export type RunListQuery = z.infer<typeof runListQuerySchema>;
export type RunListQueryInput = z.input<typeof runListQuerySchema>;

export const encodeRunListQuery = (query: RunListQueryInput): string => {
	const params = new URLSearchParams();
	if (query.queue !== undefined) params.set("queue", query.queue);
	if (query.state !== undefined) params.set("state", query.state);
	if (query.search !== undefined && query.search !== "") {
		params.set("search", query.search);
	}
	if (query.from !== undefined) params.set("from", query.from);
	if (query.to !== undefined) params.set("to", query.to);
	if (query.limit !== undefined) params.set("limit", String(query.limit));
	if (query.cursor !== undefined) params.set("cursor", query.cursor);
	return params.toString();
};

export const decodeRunListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<RunListQuery> => {
	const limit = params.get("limit");
	return runListQuerySchema.safeParse({
		queue: params.get("queue") ?? undefined,
		state: params.get("state") ?? undefined,
		search: params.get("search") ?? undefined,
		from: params.get("from") ?? undefined,
		to: params.get("to") ?? undefined,
		limit: limit === null ? undefined : Number(limit),
		cursor: params.get("cursor") ?? undefined,
	});
};

export const runListSchema = z.object({
	data: z.array(runRowSchema),
	hasMore: z.boolean(),
	nextCursor: z.string().nullable(),
});
export type RunList = z.infer<typeof runListSchema>;

export const jobDetailSchema = runRowSchema.extend({
	returnValue: z.unknown(),
	stacktrace: z.array(z.string()),
	progress: z.unknown(),
	waitMs: z.number().nullable(),
	priority: z.number().int().nullable(),
	delayMs: z.number().int().nullable(),
	backoff: z.unknown(),
	parent: jobRefSchema.nullable(),
	logCount: z.number().int(),
	options: z.record(z.string(), z.unknown()),
});
export type JobDetail = z.infer<typeof jobDetailSchema>;

export const jobLogsSchema = z.object({
	logs: z.array(z.string()),
	count: z.number().int(),
});
export type JobLogs = z.infer<typeof jobLogsSchema>;

export const activityQuerySchema = z.object({
	queue: z.string().min(1).optional(),
	state: jobListStateSchema.optional(),
});
export type ActivityQuery = z.infer<typeof activityQuerySchema>;

export const encodeActivityQuery = (query: ActivityQuery): string => {
	const params = new URLSearchParams();
	if (query.queue !== undefined) params.set("queue", query.queue);
	if (query.state !== undefined) params.set("state", query.state);
	return params.toString();
};

export const decodeActivityQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<ActivityQuery> =>
	activityQuerySchema.safeParse({
		queue: params.get("queue") ?? undefined,
		state: params.get("state") ?? undefined,
	});

export const jobsActivitySchema = z.object({
	from: z.string(),
	to: z.string(),
	bucketMs: z.number().int(),
	buckets: z.array(
		z.object({
			start: z.string(),
			completed: z.number().int(),
			failed: z.number().int(),
		}),
	),
	sampled: z.boolean(),
});
export type JobsActivity = z.infer<typeof jobsActivitySchema>;

export const jobsMetricsSchema = z.object({
	from: z.string(),
	to: z.string(),
	buckets: z.array(hourlyBucketSchema),
	summary: z.object({
		completed: z.number().int(),
		failed: z.number().int(),
		errorRate: z.number().nullable(),
		throughputPerHour: z.number(),
		avgDurationMs: z.number().nullable(),
		p50DurationMs: z.number().nullable(),
		p95DurationMs: z.number().nullable(),
		avgWaitMs: z.number().nullable(),
		p95WaitMs: z.number().nullable(),
	}),
	queues: z.array(
		z.object({
			queue: z.string(),
			completed: z.number().int(),
			failed: z.number().int(),
			p95DurationMs: z.number().nullable(),
		}),
	),
	slowest: z.array(
		jobRefSchema.extend({
			name: z.string(),
			durationMs: z.number(),
			finishedAt: z.string(),
		}),
	),
	failingNames: z.array(
		z.object({
			queue: z.string(),
			name: z.string(),
			failed: z.number().int(),
			total: z.number().int(),
			errorRate: z.number(),
			latest: jobRefSchema,
		}),
	),
	sampled: z.boolean(),
});
export type JobsMetrics = z.infer<typeof jobsMetricsSchema>;

export const jobErrorGroupSchema = z.object({
	fingerprint: z.string(),
	errorClass: z.string(),
	message: z.string(),
	sampleMessage: z.string(),
	count: z.number().int(),
	queues: z.array(z.string()),
	names: z.array(z.string()),
	firstSeen: z.string(),
	lastSeen: z.string(),
	hourly: z.array(z.number().int()),
	latest: jobRefSchema,
});
export type JobErrorGroup = z.infer<typeof jobErrorGroupSchema>;

export const jobErrorsSchema = z.object({
	from: z.string(),
	to: z.string(),
	groups: z.array(jobErrorGroupSchema),
	sampled: z.boolean(),
});
export type JobErrors = z.infer<typeof jobErrorsSchema>;

export const repeatableSchedulerSchema = z.object({
	key: z.string(),
	name: z.string(),
	queue: z.string(),
	every: z.number().int().nullable(),
	pattern: z.string().nullable(),
	tz: z.string().nullable(),
	nextRunAt: z.string().nullable(),
	lastRun: z
		.object({
			id: z.string(),
			state: jobStateSchema,
			finishedAt: z.string().nullable(),
			durationMs: z.number().nullable(),
		})
		.nullable(),
});
export type RepeatableScheduler = z.infer<typeof repeatableSchedulerSchema>;

export const delayedJobSchema = z.object({
	queue: z.string(),
	id: z.string(),
	name: z.string(),
	type: z.string().nullable(),
	runAt: z.string(),
	delayMs: z.number().int(),
});
export type DelayedJob = z.infer<typeof delayedJobSchema>;

export const jobSchedulersSchema = z.object({
	repeatable: z.array(repeatableSchedulerSchema),
	delayed: z.array(delayedJobSchema),
});
export type JobSchedulers = z.infer<typeof jobSchedulersSchema>;

export const validJobDelay = (delayMs: number): boolean =>
	Number.isSafeInteger(delayMs) &&
	delayMs >= 0 &&
	Number.isFinite(new Date(Date.now() + delayMs).valueOf());

export const enqueueInputSchema = z.object({
	queue: z.string().trim().min(1),
	name: z.string().trim().min(1).max(200),
	data: z.record(z.string(), z.unknown()),
	delayMs: z
		.number()
		.int()
		.min(0)
		.refine(validJobDelay, "Enter a shorter delay.")
		.optional(),
	priority: z.number().int().min(1).max(2_097_152).optional(),
	attempts: z.number().int().min(1).max(50).optional(),
});
export type EnqueueInput = z.input<typeof enqueueInputSchema>;

export const bulkActionSchema = z.enum(["retry", "remove", "promote"]);
export type BulkAction = z.infer<typeof bulkActionSchema>;

export const jobActionRefusal = (
	action: BulkAction,
	job: { id: string; state: string; repeatJobKey: string | null },
): string | null => {
	switch (action) {
		case "retry":
			return job.state === "failed"
				? null
				: `Job ${job.id} is ${job.state}; only failed jobs can be retried.`;
		case "promote":
			return job.state === "delayed"
				? null
				: `Job ${job.id} is ${job.state}; only delayed jobs can be run now.`;
		case "remove":
			if (job.state === "active") {
				return `Job ${job.id} is running; it can be removed once it finishes.`;
			}
			return job.state === "delayed" && job.repeatJobKey !== null
				? `Job ${job.id} is the next run of scheduler ${job.repeatJobKey}; remove the scheduler in the app instead.`
				: null;
	}
};

export const bulkInputSchema = z.object({
	action: bulkActionSchema,
	jobs: z.array(jobRefSchema).min(1).max(JOBS_BULK_MAX),
});
export type BulkInput = z.input<typeof bulkInputSchema>;

export const bulkResultSchema = z.object({
	succeeded: z.number().int(),
	failed: z.array(jobRefSchema.extend({ message: z.string() })),
});
export type BulkResult = z.infer<typeof bulkResultSchema>;

export const cleanStateSchema = z.enum([
	"completed",
	"failed",
	"delayed",
	"waiting",
]);
export type CleanState = z.infer<typeof cleanStateSchema>;

export const cleanInputSchema = z.object({
	state: cleanStateSchema,
	graceMs: z.number().int().min(0).default(0),
});
export type CleanInput = z.input<typeof cleanInputSchema>;

export const cleanResultSchema = z.object({ removed: z.number().int() });
export type CleanResult = z.infer<typeof cleanResultSchema>;

export const removedJobSchema = jobRefSchema.extend({
	removed: z.literal(true),
});
export type RemovedJob = z.infer<typeof removedJobSchema>;

export const jobsErrorCodeSchema = z.enum([
	"jobs_unavailable",
	"unknown_queue",
	"unknown_job",
	"unknown_scheduler",
	"unknown_route",
	"method_not_allowed",
	"invalid_query",
	"invalid_input",
	"read_only",
	"job_state_conflict",
	"read_failed",
	"write_failed",
]);
export type JobsErrorCode = z.infer<typeof jobsErrorCodeSchema>;

export const jobsErrorSchema = z.object({
	code: jobsErrorCodeSchema,
	message: z.string(),
});
export type JobsErrorBody = z.infer<typeof jobsErrorSchema>;

export const JOBS_ERROR_STATUS: Record<JobsErrorCode, number> = {
	jobs_unavailable: 501,
	unknown_queue: 404,
	unknown_job: 404,
	unknown_scheduler: 404,
	unknown_route: 404,
	method_not_allowed: 405,
	invalid_query: 400,
	invalid_input: 400,
	read_only: 403,
	job_state_conflict: 409,
	read_failed: 503,
	write_failed: 500,
};

export const jobsOpSchema = z.enum([
	"overview.read",
	"runs.list",
	"activity.read",
	"metrics.read",
	"errors.read",
	"schedulers.list",
	"schedulers.run",
	"job.get",
	"job.logs",
	"job.retry",
	"job.promote",
	"job.remove",
	"jobs.enqueue",
	"jobs.bulk",
	"queue.pause",
	"queue.resume",
	"queue.clean",
]);
export type JobsOp = z.infer<typeof jobsOpSchema>;

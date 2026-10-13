// Adapted from Workbench (github.com/pontusab/workbench), MIT © 2026 Pontus Abrahamsson.
import type {
	BulkAction,
	BulkInput,
	BulkResult,
	CleanInput,
	CleanResult,
	CleanState,
	EnqueueInput,
	JobRef,
	QueueSummary,
	RemovedJob,
} from "./contract";
import { StudioJobsError, toJobsError } from "./errors";
import type { JobLike, JobsQueue } from "./queue-like";
import { findQueue, summarizeQueue } from "./read";

const BULK_CONCURRENCY = 8;
const CLEAN_BATCH = 1000;
const CLEAN_MAX_ROUNDS = 50;

/** BullMQ keeps waiting jobs under `wait`, and under `paused` while the queue is paused. */
const CLEAN_TYPES: Record<CleanState, readonly string[]> = {
	completed: ["completed"],
	failed: ["failed"],
	delayed: ["delayed"],
	waiting: ["wait", "paused"],
};

/** Options that tie a job to its scheduler's timeline; a manual run drops them so it runs once, now. */
const SCHEDULING_OPTIONS = {
	repeat: true,
	jobId: true,
	delay: true,
	repeatJobKey: true,
	prevMillis: true,
	timestamp: true,
} as const;

const findJob = async (
	queues: readonly JobsQueue[],
	ref: JobRef,
): Promise<JobLike> => {
	const { queue } = findQueue(queues, ref.queue);
	const job = await queue.getJob(ref.id);
	if (job === undefined) {
		throw new StudioJobsError(
			"unknown_job",
			`Job ${ref.id} is not in ${ref.queue}.`,
		);
	}
	return job;
};

const retryFound = async (job: JobLike, ref: JobRef): Promise<void> => {
	const state = await job.getState();
	if (state !== "failed") {
		throw new StudioJobsError(
			"job_state_conflict",
			`Job ${ref.id} is ${state}; only failed jobs can be retried.`,
		);
	}
	await job.retry(state);
};

const promoteFound = async (job: JobLike, ref: JobRef): Promise<void> => {
	const state = await job.getState();
	if (state !== "delayed") {
		throw new StudioJobsError(
			"job_state_conflict",
			`Job ${ref.id} is ${state}; only delayed jobs can be run now.`,
		);
	}
	await job.promote();
};

/** BullMQ's own refusals for a locked job or a scheduler's next run; they state a conflict, not a fault. */
const REMOVE_REFUSAL = /locked by another worker|belongs to a job scheduler/;

const removeFound = async (job: JobLike, ref: JobRef): Promise<void> => {
	const state = await job.getState();
	if (state === "active") {
		throw new StudioJobsError(
			"job_state_conflict",
			`Job ${ref.id} is running; it can be removed once it finishes.`,
		);
	}
	if (state === "delayed" && job.repeatJobKey !== undefined) {
		throw new StudioJobsError(
			"job_state_conflict",
			`Job ${ref.id} is the next run of scheduler ${job.repeatJobKey}; remove the scheduler in the app instead.`,
		);
	}
	try {
		await job.remove();
	} catch (cause) {
		if (cause instanceof Error && REMOVE_REFUSAL.test(cause.message)) {
			throw new StudioJobsError("job_state_conflict", cause.message);
		}
		throw cause;
	}
};

/** Moves a failed job back to waiting. */
export const retryJob = async (
	queues: readonly JobsQueue[],
	ref: JobRef,
): Promise<void> => {
	await retryFound(await findJob(queues, ref), ref);
};

/** Moves a delayed job to waiting so it runs now. */
export const promoteJob = async (
	queues: readonly JobsQueue[],
	ref: JobRef,
): Promise<void> => {
	await promoteFound(await findJob(queues, ref), ref);
};

export const removeJob = async (
	queues: readonly JobsQueue[],
	ref: JobRef,
): Promise<RemovedJob> => {
	await removeFound(await findJob(queues, ref), ref);
	return { queue: ref.queue, id: ref.id, removed: true };
};

const runBulkItem = async (
	queues: readonly JobsQueue[],
	action: BulkAction,
	ref: JobRef,
): Promise<void> => {
	const job = await findJob(queues, ref);
	switch (action) {
		case "retry":
			return retryFound(job, ref);
		case "promote":
			return promoteFound(job, ref);
		case "remove":
			return removeFound(job, ref);
	}
};

/** Runs one action over many jobs; a job that cannot take it is reported, never fatal to the batch. */
export const bulkJobs = async (
	queues: readonly JobsQueue[],
	input: BulkInput,
): Promise<BulkResult> => {
	const outcomes: (string | null)[] = Array.from(
		{ length: input.jobs.length },
		() => null,
	);
	let next = 0;
	const lane = async (): Promise<void> => {
		while (next < input.jobs.length) {
			const index = next++;
			const ref = input.jobs[index];
			if (ref === undefined) return;
			try {
				await runBulkItem(queues, input.action, ref);
			} catch (error) {
				outcomes[index] = toJobsError(error, "write_failed").message;
			}
		}
	};
	await Promise.all(
		Array.from({ length: Math.min(BULK_CONCURRENCY, input.jobs.length) }, lane),
	);

	const failed: BulkResult["failed"] = [];
	input.jobs.forEach((ref, index) => {
		const message = outcomes[index];
		if (message !== null && message !== undefined) {
			failed.push({ queue: ref.queue, id: ref.id, message });
		}
	});
	return { succeeded: input.jobs.length - failed.length, failed };
};

export const pauseQueue = async (
	queues: readonly JobsQueue[],
	name: string,
): Promise<QueueSummary> => {
	const entry = findQueue(queues, name);
	await entry.queue.pause();
	return summarizeQueue(entry);
};

export const resumeQueue = async (
	queues: readonly JobsQueue[],
	name: string,
): Promise<QueueSummary> => {
	const entry = findQueue(queues, name);
	await entry.queue.resume();
	return summarizeQueue(entry);
};

/** Removes jobs in one state older than the grace period, in rounds so a large backlog cannot block Redis. */
export const cleanQueue = async (
	queues: readonly JobsQueue[],
	name: string,
	input: CleanInput,
): Promise<CleanResult> => {
	const { queue } = findQueue(queues, name);
	const grace = input.graceMs ?? 0;
	let removed = 0;
	for (const type of CLEAN_TYPES[input.state]) {
		for (let round = 0; round < CLEAN_MAX_ROUNDS; round++) {
			const ids = await queue.clean(grace, CLEAN_BATCH, type);
			removed += ids.length;
			if (ids.length < CLEAN_BATCH) break;
		}
	}
	return { removed };
};

const refOf = (queueName: string, id: string | undefined): JobRef => {
	if (id === undefined || id === "") {
		throw new StudioJobsError(
			"write_failed",
			`${queueName} accepted the job without an id.`,
		);
	}
	return { queue: queueName, id };
};

/** The BullMQ job options an enqueue may set; anything absent keeps the queue's default. */
type EnqueueJobOptions = {
	delay?: number;
	priority?: number;
	attempts?: number;
};

export const enqueueJob = async (
	queues: readonly JobsQueue[],
	input: EnqueueInput,
): Promise<JobRef> => {
	const { queue } = findQueue(queues, input.queue);
	const opts: EnqueueJobOptions = {};
	if (input.delayMs !== undefined) opts.delay = input.delayMs;
	if (input.priority !== undefined) opts.priority = input.priority;
	if (input.attempts !== undefined) opts.attempts = input.attempts;
	const job = await queue.add(input.name, input.data, opts);
	return refOf(queue.name, job.id);
};

/**
 * Enqueues a one-off copy of a scheduler's template job, leaving the schedule untouched. The scheduler is looked
 * up through `getJobSchedulers` because BullMQ's singular `getJobScheduler` mis-parses some keys.
 */
export const runSchedulerNow = async (
	queues: readonly JobsQueue[],
	queueName: string,
	key: string,
): Promise<JobRef> => {
	const { queue } = findQueue(queues, queueName);
	const scheduler = (await queue.getJobSchedulers()).find(
		(entry) => entry.key === key,
	);
	if (scheduler === undefined) {
		throw new StudioJobsError(
			"unknown_scheduler",
			`No scheduler ${key} in ${queueName}.`,
		);
	}
	const opts = Object.fromEntries(
		Object.entries(scheduler.template?.opts ?? {}).filter(
			([option]) => !Object.hasOwn(SCHEDULING_OPTIONS, option),
		),
	);
	const job = await queue.add(
		scheduler.name,
		scheduler.template?.data ?? {},
		opts,
	);
	return refOf(queue.name, job.id);
};

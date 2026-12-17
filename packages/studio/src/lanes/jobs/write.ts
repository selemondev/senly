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
import { jobActionRefusal } from "./contract";
import { StudioJobsError, toJobsError } from "./errors";
import type { JobLike, JobsQueue } from "./queue-like";
import { findQueue, summarizeQueue } from "./read";

const BULK_CONCURRENCY = 8;
const CLEAN_BATCH = 1000;
const CLEAN_MAX_ROUNDS = 50;

const CLEAN_TYPES: Record<CleanState, readonly string[]> = {
	completed: ["completed"],
	failed: ["failed"],
	delayed: ["delayed"],
	waiting: ["wait", "paused"],
};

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

const refuseUnless = async (
	action: BulkAction,
	job: JobLike,
	ref: JobRef,
): Promise<void> => {
	const refusal = jobActionRefusal(action, {
		id: ref.id,
		state: await job.getState(),
		repeatJobKey: job.repeatJobKey ?? null,
	});
	if (refusal !== null) {
		throw new StudioJobsError("job_state_conflict", refusal);
	}
};

const retryFound = async (job: JobLike, ref: JobRef): Promise<void> => {
	await refuseUnless("retry", job, ref);
	await job.retry("failed");
};

const promoteFound = async (job: JobLike, ref: JobRef): Promise<void> => {
	await refuseUnless("promote", job, ref);
	await job.promote();
};

const REMOVE_REFUSAL = /locked by another worker|belongs to a job scheduler/;

const removeFound = async (job: JobLike, ref: JobRef): Promise<void> => {
	await refuseUnless("remove", job, ref);
	try {
		await job.remove();
	} catch (cause) {
		if (cause instanceof Error && REMOVE_REFUSAL.test(cause.message)) {
			throw new StudioJobsError("job_state_conflict", cause.message);
		}
		throw cause;
	}
};

export const retryJob = async (
	queues: readonly JobsQueue[],
	ref: JobRef,
): Promise<void> => {
	await retryFound(await findJob(queues, ref), ref);
};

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

/**
 * Refactor notes:
 * - Collapsed one small config builder to a single-expression return.
 * - Kept queue configuration behavior unchanged.
 */
import type { JobsOptions, QueueOptions } from "bullmq";
import { Queue } from "bullmq";
import type {
	ConnectionConfig,
	InternalQueues,
	QueueRetentionConfig,
	SenlyQueueOptions,
} from "@/core/types/queues.interface";
import {
	DEFAULT_QUEUE_JOB_OPTIONS,
	DEFAULT_QUEUE_JOB_RETENTION,
	QUEUE_IDS,
	QUEUES,
} from "../constant";

export const createQueueRetentionConfig = (
	opts?: QueueRetentionConfig,
): QueueRetentionConfig => ({
	ttl: {
		completed:
			opts?.ttl?.completed ?? DEFAULT_QUEUE_JOB_RETENTION.ttl.completed,
		failed: opts?.ttl?.failed ?? DEFAULT_QUEUE_JOB_RETENTION.ttl.failed,
	},
	max: {
		completed:
			opts?.max?.completed ?? DEFAULT_QUEUE_JOB_RETENTION.max.completed,
		failed: opts?.max?.failed ?? DEFAULT_QUEUE_JOB_RETENTION.max.failed,
	},
});
export const createQueueJobDefaultOptions = (opts: {
	queueKey: keyof InternalQueues;
	retentionConfig: QueueRetentionConfig;
}): JobsOptions => {
	const mechanics = DEFAULT_QUEUE_JOB_OPTIONS[opts.queueKey];

	if (!mechanics) {
		throw new Error(
			`Missing DEFAULT_QUEUE_JOB_OPTIONS for queueKey: ${String(opts.queueKey)}`,
		);
	}
	return {
		attempts: mechanics.attempts,
		backoff: {
			type: mechanics.backoffType ?? "exponential",
			delay: mechanics.backoffDelay,
			jitter: mechanics.jitter,
		},
		removeOnComplete: {
			age: opts.retentionConfig.ttl?.completed,
			count: opts.retentionConfig.max?.completed,
		},
		removeOnFail: {
			age: opts.retentionConfig.ttl?.failed,
			count: opts.retentionConfig.max?.failed,
		},
	};
};

export const createQueues = (
	connectionConfig: ConnectionConfig,
	options?: SenlyQueueOptions,
): InternalQueues => {
	const { connection, prefix } = connectionConfig;
	const queues = {} as InternalQueues;

	for (const { key, id } of QUEUES) {
		const queueId = QUEUE_IDS[id];
		const name = prefix ? `${prefix}-${queueId}` : queueId;
		const retention = createQueueRetentionConfig(options?.[key]);
		const queueOptions: QueueOptions = {
			connection,
			defaultJobOptions: createQueueJobDefaultOptions({
				queueKey: key,
				retentionConfig: retention,
			}),
		};
		queues[key] = new Queue(name, queueOptions);
	}

	return queues;
};

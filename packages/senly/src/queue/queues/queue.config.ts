import { createWorkerLog } from "@senly/logger";
import type {
	ConnectionOptions,
	JobsOptions,
	Queue,
	QueueOptions,
} from "bullmq";

import type {
	ConnectionConfig,
	InternalQueues,
	QueueRetentionConfig,
	SenlyQueueOptions,
} from "@/core/types/queues.interface";

import { bullmq } from "../bullmq";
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

export const failFastConnection = (
	connection: ConnectionOptions,
): ConnectionOptions =>
	bullmq().isRedisInstance(connection)
		? connection
		: { ...connection, enableOfflineQueue: false };

export const closeQueue = async (queue: Queue): Promise<void> => {
	try {
		await queue.close();
	} catch (error) {
		if (bullmq().isRedisInstance(queue.opts.connection)) throw error;
		const client = await queue.getBackend().client;
		if (client.status === "ready") throw error;
		client.disconnect();
	}
};

export const createQueues = (
	connectionConfig: ConnectionConfig,
	options?: SenlyQueueOptions,
): InternalQueues => {
	const { Queue } = bullmq();
	const { connection, prefix } = connectionConfig;
	// SAFETY: every required key in QUEUES is populated in the loop below before returning.
	const queues = {} as InternalQueues;
	const queueEntries: {
		key: keyof InternalQueues;
		id: keyof typeof QUEUE_IDS;
	}[] = [
		...QUEUES,
		...(connectionConfig.email
			? [{ key: "email", id: "QUEUE_EMAIL" } as const]
			: []),
		...(connectionConfig.sms ? [{ key: "sms", id: "QUEUE_SMS" } as const] : []),
		...(connectionConfig.testClocks
			? [{ key: "testClock", id: "QUEUE_TEST_CLOCK" } as const]
			: []),
	];

	for (const { key, id } of queueEntries) {
		const queueId = QUEUE_IDS[id];
		const name = prefix ? `${prefix}-${queueId}` : queueId;
		const retention = createQueueRetentionConfig(options?.[key]);
		const queueOptions: QueueOptions = {
			connection: failFastConnection(connection),
			defaultJobOptions: createQueueJobDefaultOptions({
				queueKey: key,
				retentionConfig: retention,
			}),
		};
		const queue = new Queue(name, queueOptions);
		queue.on("error", (error) => {
			createWorkerLog({
				queue: { queueName: key },
				outcome: "failed",
			}).error(error, { error: { message: error.message } });
		});
		queues[key] = queue;
	}

	return queues;
};

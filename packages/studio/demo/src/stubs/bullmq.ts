type Job = { queue: string; name: string; data: unknown };

const enqueued: Job[] = [];

export class Queue {
	constructor(readonly name: string) {}

	async add(name: string, data: unknown) {
		enqueued.push({ queue: this.name, name, data });
		return { id: String(enqueued.length), name, data };
	}

	async addBulk(jobs: Array<{ name: string; data: unknown }>) {
		return Promise.all(jobs.map((job) => this.add(job.name, job.data)));
	}

	async upsertJobScheduler(): Promise<void> {}

	async removeJobScheduler(): Promise<void> {}

	async getJob(): Promise<null> {
		return null;
	}

	async getJobState(): Promise<string> {
		return "unknown";
	}

	async remove(): Promise<number> {
		return 0;
	}

	async getJobs(): Promise<never[]> {
		return [];
	}

	async getJobCounts(): Promise<Record<string, number>> {
		return {};
	}

	async close(): Promise<void> {}

	async waitUntilReady(): Promise<void> {}

	on(): this {
		return this;
	}
}

export class QueueEvents {
	on(): this {
		return this;
	}

	async close(): Promise<void> {}
}

export class Worker {
	constructor() {
		throw new Error("bullmq workers do not run in the browser demo");
	}
}

export class UnrecoverableError extends Error {}

export class DelayedError extends Error {}

type RedisClientMethods = {
	connect?: unknown;
	disconnect?: unknown;
	duplicate?: unknown;
};

export const isRedisInstance = (
	connection: RedisClientMethods | null | undefined,
): boolean =>
	typeof connection?.connect === "function" &&
	typeof connection.disconnect === "function" &&
	typeof connection.duplicate === "function";

export default {
	Queue,
	QueueEvents,
	Worker,
	UnrecoverableError,
	DelayedError,
	isRedisInstance,
};

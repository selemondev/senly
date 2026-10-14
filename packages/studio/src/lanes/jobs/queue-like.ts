/**
 * The slice of BullMQ the jobs lane uses, typed structurally: Studio reads the app's own `Queue` objects and does
 * not depend on `bullmq`, so an app on a nearby BullMQ release still fits. Matches bullmq 5.x.
 */

export interface JobLike {
	id?: string;
	name: string;
	data: unknown;
	opts: object;
	progress: unknown;
	attemptsMade: number;
	attemptsStarted?: number;
	timestamp: number;
	processedOn?: number;
	finishedOn?: number;
	delay?: number;
	failedReason?: string;
	stacktrace: string[] | null;
	returnvalue: unknown;
	repeatJobKey?: string;
	parentKey?: string;
	parent?: { id?: string; queueKey: string };
	getState(): Promise<string>;
	retry(state?: "completed" | "failed"): Promise<void>;
	promote(): Promise<void>;
	remove(): Promise<void>;
}

export interface JobSchedulerLike {
	key: string;
	name: string;
	id?: string | null;
	every?: number | null;
	pattern?: string | null;
	tz?: string | null;
	next?: number | null;
	template?: { data?: unknown; opts?: object };
}

/** ioredis, as far as the sampler needs it; bullmq types its client loosely, so callers narrow with {@link isRedisLike}. */
export interface RedisLike {
	zrevrangebyscore(
		key: string,
		max: number | string,
		min: number | string,
		...args: (string | number)[]
	): Promise<string[]>;
}

export const isRedisLike = (client: unknown): client is RedisLike =>
	typeof (client as Partial<RedisLike> | null)?.zrevrangebyscore === "function";

export interface QueueLike {
	name: string;
	toKey(type: string): string;
	readonly client: Promise<unknown>;
	getJobCounts(...types: string[]): Promise<Record<string, number>>;
	isPaused(): Promise<boolean>;
	getWorkersCount(): Promise<number>;
	getJobs(
		types?: string[] | string,
		start?: number,
		end?: number,
		asc?: boolean,
	): Promise<(JobLike | undefined)[]>;
	getJob(id: string): Promise<JobLike | undefined>;
	getJobLogs(
		id: string,
		start?: number,
		end?: number,
		asc?: boolean,
	): Promise<{ logs: string[]; count: number }>;
	getJobSchedulers(
		start?: number,
		end?: number,
		asc?: boolean,
	): Promise<JobSchedulerLike[]>;
	pause(): Promise<void>;
	resume(): Promise<void>;
	clean(grace: number, limit: number, type?: string): Promise<string[]>;
	add(
		name: string,
		data: unknown,
		opts?: Record<string, unknown>,
	): Promise<{ id?: string }>;
}

/** A queue the lane serves, with Senly's key for it (`payment`, `plugin:<namespace>`). */
export interface JobsQueue {
	key: string;
	queue: QueueLike;
}

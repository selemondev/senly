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

export interface RedisLike {
	zrevrangebyscore(
		key: string,
		max: number | string,
		min: number | string,
		...args: (string | number)[]
	): Promise<string[]>;
}

export const isRedisLike = (client: unknown): client is RedisLike =>
	client instanceof Object &&
	"zrevrangebyscore" in client &&
	client.zrevrangebyscore instanceof Function;

export interface JobAddOptions {
	delay?: number;
	priority?: number;
	attempts?: number;
}

export interface QueueLike {
	name: string;
	toKey(type: string): string;
	getBackend(): { readonly client: Promise<unknown> };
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
	// STRUCTURAL: structural view of BullMQ Queue.add whose job payload has no fixed domain schema.
	add(
		name: string,
		data: unknown,
		opts?: JobAddOptions,
	): Promise<{ id?: string }>;
}

export interface JobsQueue {
	key: string;
	queue: QueueLike;
}

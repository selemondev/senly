export type RateLimitCategory =
	| "read"
	| "create"
	| "update"
	| "delete"
	| "validate";

export interface RateLimitConsumeResult {
	admitted: boolean;
	/** Admitted requests in the window, after this attempt. */
	count: number;
	/** Slots still available (`maxRequests - count`, floored at 0). */
	remaining: number;
	/** Earliest epoch millisecond a retry can pass if no new requests arrive. */
	reset: number;
	/** Entry the attempt added to every bucket; pass it to `release` to uncount the attempt. Absent when any bucket was full. */
	member?: string;
}

export interface RateLimitBucket {
	key: string;
	maxRequests: number;
	windowSeconds: number;
}

export interface RedisClient<TRaw = unknown> {
	prefixKey: (key: string) => string;
	get<T>(key: string): Promise<T | null>;
	set<T>(key: string, value: T, ttlMs?: number): Promise<void>;
	compareAndSet?<T>(
		key: string,
		expected: T | null,
		next: T,
		ttlMs: number,
	): Promise<boolean>;
	setIfAbsent?<T>(key: string, value: T, ttlMs: number): Promise<boolean>;
	delIfValue?<T>(key: string, value: T): Promise<boolean>;
	del(key: string): Promise<void>;
	consume(
		key: string,
		maxRequests: number,
		windowSeconds: number,
	): Promise<RateLimitConsumeResult>;
	/** Counts the attempt in every bucket only when all have room; each result's `admitted` says whether its bucket had room. */
	consumeAll(
		buckets: readonly RateLimitBucket[],
	): Promise<RateLimitConsumeResult[]>;
	/** Removes the attempt `member` names from the bucket at `key`, freeing its slot. */
	release?(key: string, member: string): Promise<void>;
	/** Records an instance heartbeat expiry in a shared hash and refreshes its TTL. */
	heartbeatSet?(
		key: string,
		instanceId: string,
		expiresAtMs: number,
		ttlMs: number,
	): Promise<void>;
	/** Removes one instance from a heartbeat hash without disturbing other live instances. */
	heartbeatDel?(key: string, instanceId: string): Promise<void>;
	/** Returns true when at least one instance in the heartbeat hash has not expired. */
	heartbeatActive?(key: string, nowMs: number): Promise<boolean>;
	getRawClient(): TRaw;
}

export interface RedisClientConfig<T> {
	client: T;
	/** @defaultValue "senly:" */
	keyPrefix?: string;
}

export interface RateLimitAction {
	consume(
		key: string,
		maxRequests: number,
		windowSeconds: number,
	): Promise<RateLimitConsumeResult>;
	remove(key: string, member: string): Promise<void>;
}

export interface RateLimitConfig {
	maxRequests: number;
	windowSeconds: number;
}

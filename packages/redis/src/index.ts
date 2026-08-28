export type RateLimitCategory =
	| "read"
	| "create"
	| "update"
	| "delete"
	| "billing";

/** Result of an atomic rate-limit admission attempt. */
export interface RateLimitConsumeResult {
	/** Whether this request was admitted into the window. */
	admitted: boolean;
	/** Admitted requests currently inside the window (after this attempt). */
	count: number;
	/** Slots still available (`maxRequests - count`, floored at 0). */
	remaining: number;
	/** Earliest epoch millisecond a retry can pass if no new requests arrive. */
	reset: number;
}

/** The normalized Redis surface Senly uses, regardless of the underlying client. */
export interface RedisClient<TRaw = unknown> {
	prefixKey: (key: string) => string;
	get<T>(key: string): Promise<T | null>;
	set<T>(key: string, value: T, ttlMs?: number): Promise<void>;
	setIfAbsent?<T>(key: string, value: T, ttlMs: number): Promise<boolean>;
	delIfValue?<T>(key: string, value: T): Promise<boolean>;
	del(key: string): Promise<void>;
	consume(
		key: string,
		maxRequests: number,
		windowSeconds: number,
	): Promise<RateLimitConsumeResult>;
	getRawClient(): TRaw;
}

/** Provider client and key namespace passed to an adapter. */
export interface RedisClientConfig<T> {
	client: T;
	/** @defaultValue "senly:" */
	keyPrefix?: string;
}

/** Mutates sliding-window rate-limit state. */
export interface RateLimitAction {
	consume(
		key: string,
		maxRequests: number,
		windowSeconds: number,
	): Promise<RateLimitConsumeResult>;
	remove(key: string, member: string): Promise<void>;
}

/** Sliding-window limit applied to a rate-limit category. */
export interface RateLimitConfig {
	maxRequests: number;
	windowSeconds: number;
}

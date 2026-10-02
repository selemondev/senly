export type RateLimitCategory =
	| "read"
	| "create"
	| "update"
	| "delete"
	| "billing";

export interface RateLimitConsumeResult {
	admitted: boolean;
	/** Admitted requests in the window, after this attempt. */
	count: number;
	/** Slots still available (`maxRequests - count`, floored at 0). */
	remaining: number;
	/** Earliest epoch millisecond a retry can pass if no new requests arrive. */
	reset: number;
}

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

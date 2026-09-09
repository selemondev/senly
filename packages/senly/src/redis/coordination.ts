import { randomUUID } from "node:crypto";

import type { LogFieldInput, PublicLogger } from "@senly/logger";

import type { RedisClient } from "../types/redis";

export interface DuplicateWorkGuard {
	key: string;
	token: string;
	acquired: boolean;
	degraded: boolean;
}

export interface DuplicateWorkGuardOptions {
	redis: RedisClient;
	key: string;
	ttlMs: number;
	logger?: PublicLogger;
	fields?: LogFieldInput;
	skipReason?: string;
}

const logFields = (
	fields: LogFieldInput | undefined,
	options: {
		outcome?: LogFieldInput["outcome"];
		reason?: string;
		degraded?: boolean;
		details?: Record<string, unknown>;
	},
): LogFieldInput => ({
	...(fields ?? {}),
	...(options.outcome ? { outcome: options.outcome } : {}),
	coordination: {
		...fields?.coordination,
		mechanism: "redis",
		leaseKey: (options.details?.coordinationKey as string | undefined) ?? null,
		reason: options.reason ?? null,
		ttlMs: (options.details?.ttlMs as number | undefined) ?? null,
		degraded: options.degraded ?? null,
	},
	details: {
		...((fields?.details as Record<string, unknown> | undefined) ?? {}),
		...(options.details ?? {}),
	},
});

export const acquireDuplicateWorkGuard = async (
	options: DuplicateWorkGuardOptions,
): Promise<DuplicateWorkGuard> => {
	const token = randomUUID();

	try {
		if (!options.redis.setIfAbsent) {
			options.logger?.warn(
				"Redis coordination unavailable",
				logFields(options.fields, {
					outcome: "degraded",
					reason: "missing_atomic_set_if_absent",
					degraded: true,
					details: {
						coordinationKey: options.key,
						ttlMs: options.ttlMs,
					},
				}),
			);

			return {
				key: options.key,
				token,
				acquired: true,
				degraded: true,
			};
		}

		const acquired = await options.redis.setIfAbsent(
			options.key,
			token,
			options.ttlMs,
		);

		if (!acquired) {
			options.logger?.info(
				"Redis duplicate-work guard contended",
				logFields(options.fields, {
					outcome: "duplicate",
					reason: "lease_already_held",
					details: {
						coordinationKey: options.key,
						duplicate: true,
						lockContention: true,
						ttlMs: options.ttlMs,
					},
				}),
			);
		}

		return {
			key: options.key,
			token,
			acquired,
			degraded: false,
		};
	} catch (error) {
		options.logger?.warn(
			"Redis coordination unavailable",
			logFields(options.fields, {
				outcome: "degraded",
				reason: "redis_unavailable",
				degraded: true,
				details: {
					coordinationKey: options.key,
					ttlMs: options.ttlMs,
					error: error instanceof Error ? error.message : String(error),
				},
			}),
		);

		return {
			key: options.key,
			token,
			acquired: true,
			degraded: true,
		};
	}
};

export const releaseDuplicateWorkGuard = async (
	options: DuplicateWorkGuardOptions,
	guard: DuplicateWorkGuard,
): Promise<void> => {
	if (!guard.acquired || guard.degraded) return;

	try {
		if (!options.redis.delIfValue) {
			options.logger?.warn(
				"Redis coordination release skipped",
				logFields(options.fields, {
					outcome: "degraded",
					reason: "missing_atomic_token_release",
					degraded: true,
					details: {
						coordinationKey: options.key,
						ttlMs: options.ttlMs,
					},
				}),
			);
			return;
		}

		await options.redis.delIfValue(options.key, guard.token);
	} catch (error) {
		options.logger?.warn(
			"Redis coordination release failed",
			logFields(options.fields, {
				outcome: "degraded",
				reason: "release_failed",
				degraded: true,
				details: {
					coordinationKey: options.key,
					ttlMs: options.ttlMs,
					error: error instanceof Error ? error.message : String(error),
				},
			}),
		);
	}
};

export const withDuplicateWorkGuard = async <T>(
	options: DuplicateWorkGuardOptions & {
		// Correctness-critical flows should set this so Redis contention never
		// bypasses durable database replay or state-transition guards.
		runWhenContended?: boolean;
	},
	task: (guard: DuplicateWorkGuard) => Promise<T>,
): Promise<T | undefined> => {
	const guard = await acquireDuplicateWorkGuard(options);

	if (!guard.acquired && !options.runWhenContended) {
		options.logger?.warn(
			"Duplicate work skipped",
			logFields(options.fields, {
				outcome: "duplicate_work_skipped",
				reason: options.skipReason ?? "lease_already_held",
				details: {
					coordinationKey: options.key,
					ttlMs: options.ttlMs,
				},
			}),
		);
		return undefined;
	}

	try {
		return await task(guard);
	} finally {
		await releaseDuplicateWorkGuard(options, guard);
	}
};

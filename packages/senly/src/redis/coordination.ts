import { randomUUID } from "node:crypto";

import type { LogFieldInput, PublicLogger } from "@senly/logger";

import type { RedisClient } from "../types/redis";

export interface DuplicateWorkGuard {
	key: string;
	token: string;
	state: "acquired" | "contended" | "degraded";
}

export interface DuplicateWorkGuardOptions {
	redis: RedisClient;
	key: string;
	ttlMs: number;
	logger?: PublicLogger;
	fields?: LogFieldInput;
	skipReason?: string;
}

type LogFieldValue = LogFieldInput["details"];

type LogFieldRecord = { readonly [key: string]: LogFieldValue };

type CoordinationLogDetails = {
	coordinationKey: string;
	ttlMs: number;
	duplicate?: boolean;
	lockContention?: boolean;
	error?: string;
};

const isLogFieldRecord = (
	value: LogFieldInput["details"],
): value is LogFieldRecord =>
	value !== null &&
	value !== undefined &&
	value instanceof Object &&
	!Array.isArray(value) &&
	!(value instanceof Date) &&
	!(value instanceof Error) &&
	!(value instanceof RegExp) &&
	!(value instanceof URL);

const logFields = (
	fields: LogFieldInput | undefined,
	options: {
		outcome?: LogFieldInput["outcome"];
		reason?: string;
		degraded?: boolean;
		details?: CoordinationLogDetails;
	},
): LogFieldInput => {
	const fieldDetails = fields?.details;
	const existingDetails = isLogFieldRecord(fieldDetails)
		? fieldDetails
		: undefined;
	const details = {
		...existingDetails,
		...options.details,
	} satisfies LogFieldRecord;
	const result: LogFieldInput = {
		...fields,
		coordination: {
			...fields?.coordination,
			mechanism: "redis",
			leaseKey: options.details?.coordinationKey ?? null,
			reason: options.reason ?? null,
			ttlMs: options.details?.ttlMs ?? null,
			degraded: options.degraded ?? null,
		},
		details,
	};
	if (options.outcome) {
		result.outcome = options.outcome;
	}
	return result;
};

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
				state: "degraded",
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
			state: acquired ? "acquired" : "contended",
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
			state: "degraded",
		};
	}
};

export const releaseDuplicateWorkGuard = async (
	options: DuplicateWorkGuardOptions,
	guard: DuplicateWorkGuard,
): Promise<void> => {
	if (guard.state !== "acquired") return;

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
		runWhenContended?: boolean;
	},
	task: (guard: DuplicateWorkGuard) => Promise<T>,
): Promise<T | undefined> => {
	const guard = await acquireDuplicateWorkGuard(options);

	if (guard.state === "contended" && !options.runWhenContended) {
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

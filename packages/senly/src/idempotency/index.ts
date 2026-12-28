import { createHash } from "node:crypto";

import {
	IdempotencyInProgressError,
	IdempotencyKeyReuseError,
	IdempotencyKeyTooLongError,
	IdempotencyOwnershipLostError,
	IdempotencyRecordExpiredError,
} from "@senly/errors";
import { IdempotencyRecordStatus } from "@senly/machines/idempotency_record/idempotency_record.machine";

import {
	errorResponse,
	type ErrorResponseOptions,
	StoredErrorResponse,
} from "../api/error-response";
import { newRequestId } from "../api/middlewares/request-id";
import { realClock } from "../context/clock";
import { runInSavepoint } from "../context/transaction";
import type { ApiErrorEnvelope } from "../errors";
import type { PublicLogger } from "../logger";
import type { IdempotencyRecord, InternalAdapter } from "../types/context";

const MAX_ACQUIRE_ATTEMPTS = 3;
const ACQUIRE_BACKOFF_MS = 10;

const backoffBeforeReacquire = (attempt: number): Promise<void> =>
	new Promise((resolve) => {
		setTimeout(resolve, ACQUIRE_BACKOFF_MS * attempt * (1 + Math.random()));
	});

export type IdempotencyAcquireResult =
	| { kind: "acquired"; record: IdempotencyRecord }
	| { kind: "completed"; record: IdempotencyRecord; response: unknown }
	| { kind: "in_progress"; record: IdempotencyRecord }
	| { kind: "failed"; record: IdempotencyRecord; error: unknown };

export type IdempotencyClaim =
	| { kind: "acquired"; recordId: string; lockToken: number }
	| { kind: "replay"; response: unknown; responseStatus: number | null };

export interface IdempotencyStoreContext {
	internalAdapter: Pick<
		InternalAdapter,
		| "createIdempotencyRecord"
		| "findIdempotencyRecord"
		| "updateIdempotencyRecord"
		| "updateIdempotencyRecordIfCurrent"
		| "reclaimUnreplayableIdempotencyRecord"
		| "deleteIdempotencyRecordIfCurrent"
	>;
}

export type IdempotencySettleContext = IdempotencyStoreContext & {
	logger: Pick<PublicLogger, "error">;
	paymentRegistry?: ErrorResponseOptions["paymentRegistry"];
};

const DEFAULT_LOCK_MS = 5 * 60 * 1000;
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_KEY_LENGTH = 255;

export interface IdempotencyHeaderSource {
	getHeader(name: string): string | null | undefined;
	request?: Request | undefined;
}

export const readIdempotencyKey = (
	ctx: IdempotencyHeaderSource,
): string | undefined => {
	const header = (
		ctx.getHeader("idempotency-key") ??
		ctx.request?.headers.get("idempotency-key")
	)?.trim();
	const key =
		header &&
		header.length >= 2 &&
		header.startsWith('"') &&
		header.endsWith('"')
			? header.slice(1, -1)
			: header;
	if (!key?.trim()) return undefined;
	if ([...key].length > MAX_KEY_LENGTH) {
		throw new IdempotencyKeyTooLongError(MAX_KEY_LENGTH);
	}
	return key;
};

type KeyComparator = (left: string, right: string) => number;

const codeUnitOrder: KeyComparator = (left, right) =>
	left < right ? -1 : left > right ? 1 : 0;

const localeOrder: KeyComparator = (left, right) => left.localeCompare(right);

// STRUCTURAL: identifies arbitrary non-null, non-function object values during JSON normalization and error-chain walking.
const isObjectLike = (value: unknown): value is object =>
	value !== null &&
	!(value instanceof Function) &&
	(value instanceof Object ||
		Object.prototype.toString.call(value) === "[object Object]");

// STRUCTURAL: the fingerprint covers whatever JSON a request carried.
const normalizeWith = (value: unknown, compare: KeyComparator): unknown => {
	if (Array.isArray(value))
		return value.map((item) => normalizeWith(item, compare));
	if (!isObjectLike(value)) return value;

	const entries = Object.entries(value)
		.filter(([, entryValue]) => entryValue !== undefined)
		.sort(([left], [right]) => compare(left, right));

	return Object.fromEntries(
		entries.map(([key, entryValue]) => [
			key,
			normalizeWith(entryValue, compare),
		]),
	);
};

// STRUCTURAL: the fingerprinted payload is arbitrary request JSON.
export const stableStringify = (value: unknown): string =>
	JSON.stringify(normalizeWith(value, codeUnitOrder));

const sha256 = (text: string): string =>
	createHash("sha256").update(text).digest("hex");

// STRUCTURAL: the fingerprinted params are arbitrary request JSON.
export const hashIdempotencyRequest = (params: unknown): string =>
	sha256(stableStringify(params));

export type IdempotencyRequestHashes = {
	requestHash: string;
	legacyRequestHash: string;
};

// STRUCTURAL: the fingerprinted params are arbitrary request JSON.
export const idempotencyRequestHashes = (
	params: unknown,
): IdempotencyRequestHashes => ({
	requestHash: hashIdempotencyRequest(params),
	legacyRequestHash: sha256(JSON.stringify(normalizeWith(params, localeOrder))),
});

type DatabaseErrorRecord = {
	code?: string | number;
	errno?: number;
	message?: string;
	constraint?: string;
	constraint_name?: string;
	cause?: unknown;
};

const databaseErrorChain = (cause: unknown): DatabaseErrorRecord[] => {
	const chain: DatabaseErrorRecord[] = [];
	const seen = new Set<unknown>();
	let current = cause;
	while (isObjectLike(current) && !seen.has(current)) {
		seen.add(current);
		// SAFETY: pg, mysql2 and PGlite errors are objects whose code, message, constraint, constraint_name and cause fields are all optional.
		const record = current as DatabaseErrorRecord;
		chain.push(record);
		current = record.cause;
	}
	return chain;
};

const isUniqueViolationRecord = (record: DatabaseErrorRecord): boolean => {
	const code = String(record.code ?? "");
	return code === "23505" || code === "ER_DUP_ENTRY" || record.errno === 1062;
};

export const isUniqueConstraintViolation = (cause: unknown): boolean =>
	databaseErrorChain(cause).some(isUniqueViolationRecord);

export const violatesConstraint = (
	cause: unknown,
	constraint: string,
): boolean =>
	databaseErrorChain(cause).some((record) => {
		if (
			record.constraint === constraint ||
			record.constraint_name === constraint
		) {
			return true;
		}
		if (Object.prototype.toString.call(record.errno) !== "[object Number]")
			return false;
		const message = record.message ?? "";
		const mysqlName = constraint.endsWith("_pkey")
			? `${constraint.slice(0, -"_pkey".length)}.PRIMARY`
			: constraint;
		return [constraint, mysqlName].some(
			(name) =>
				message.includes(`'${name}'`) ||
				message.includes(`.${name}'`) ||
				message.includes(`\`${name}\``),
		);
	});

type StoredJsonValue =
	| string
	| number
	| boolean
	| null
	| StoredJsonValue[]
	| { [key: string]: StoredJsonValue };

const parseStoredBody = (body: string | null): StoredJsonValue => {
	if (!body) return null;
	try {
		return JSON.parse(body);
	} catch {
		return body;
	}
};

const assertReusableRecord = (
	record: IdempotencyRecord,
	requestHash: string,
	legacyRequestHash?: string,
): void => {
	if (
		record.request_hash !== requestHash &&
		record.request_hash !== legacyRequestHash
	) {
		throw new IdempotencyKeyReuseError(record.scope);
	}

	if (record.expires_at <= Math.floor(realClock.now().getTime() / 1000)) {
		throw new IdempotencyRecordExpiredError(record.scope);
	}
};

const getIdempotencyReplay = async (
	ctx: IdempotencyStoreContext,
	params: {
		scope: string;
		key: string;
		requestHash: string;
		legacyRequestHash?: string;
	},
): Promise<Exclude<IdempotencyAcquireResult, { kind: "acquired" }> | null> => {
	const record = await ctx.internalAdapter.findIdempotencyRecord(
		params.scope,
		params.key,
	);
	if (!record) return null;

	assertReusableRecord(record, params.requestHash, params.legacyRequestHash);

	if (record.status === IdempotencyRecordStatus.COMPLETED) {
		return {
			kind: "completed",
			record,
			response: parseStoredBody(record.response_body),
		};
	}

	if (record.status === IdempotencyRecordStatus.PENDING) {
		return { kind: "in_progress", record };
	}

	if (record.status === IdempotencyRecordStatus.FAILED) {
		return {
			kind: "failed",
			record,
			error: parseStoredBody(record.error_body),
		};
	}

	throw new IdempotencyRecordExpiredError(record.scope);
};

type AcquireParams = {
	scope: string;
	key: string;
	requestHash: string;
	legacyRequestHash?: string;
	expiresAt?: Date;
	lockedUntil?: Date;
};

export const acquireIdempotencyRecord = async (
	ctx: IdempotencyStoreContext,
	params: AcquireParams,
	attemptsLeft = MAX_ACQUIRE_ATTEMPTS,
): Promise<IdempotencyAcquireResult> => {
	const now = realClock.now().getTime();
	const lockedUntil = params.lockedUntil ?? new Date(now + DEFAULT_LOCK_MS);
	try {
		const record = await runInSavepoint(() =>
			ctx.internalAdapter.createIdempotencyRecord({
				scope: params.scope,
				key: params.key,
				request_hash: params.requestHash,
				status: IdempotencyRecordStatus.PENDING,
				locked_until: lockedUntil,
				expires_at: params.expiresAt ?? new Date(now + DEFAULT_TTL_MS),
			}),
		);

		return { kind: "acquired", record };
	} catch (error) {
		if (!isUniqueConstraintViolation(error)) throw error;

		const replay = await getIdempotencyReplay(ctx, params);
		if (!replay) {
			if (attemptsLeft <= 1) {
				throw new IdempotencyInProgressError(params.scope);
			}
			await backoffBeforeReacquire(MAX_ACQUIRE_ATTEMPTS - attemptsLeft + 1);
			return acquireIdempotencyRecord(ctx, params, attemptsLeft - 1);
		}
		if (
			replay.kind === "in_progress" &&
			replay.record.locked_until !== null &&
			replay.record.locked_until <= now
		) {
			const record = await ctx.internalAdapter.updateIdempotencyRecordIfCurrent(
				replay.record.id,
				new Date(replay.record.locked_until),
				{
					status: IdempotencyRecordStatus.PENDING,
					locked_until: lockedUntil,
				},
			);
			if (record) return { kind: "acquired", record };
		}
		if (replay.kind === "failed" && replay.record.response_status === null) {
			const record =
				await ctx.internalAdapter.reclaimUnreplayableIdempotencyRecord(
					replay.record.id,
					lockedUntil,
				);
			return record
				? { kind: "acquired", record }
				: { kind: "in_progress", record: replay.record };
		}
		return replay;
	}
};

export const completeIdempotencyRecord = async (
	ctx: IdempotencyStoreContext,
	params: {
		recordId: string;
		lockToken: number;
		responseBody: unknown;
		responseStatus: number;
	},
): Promise<IdempotencyRecord> => {
	const record = await ctx.internalAdapter.updateIdempotencyRecordIfCurrent(
		params.recordId,
		new Date(params.lockToken),
		{
			status: IdempotencyRecordStatus.COMPLETED,
			response_body: stableStringify(params.responseBody),
			response_status: params.responseStatus,
			locked_until: null,
			completed_at: realClock.now(),
		},
	);
	if (!record) throw new IdempotencyOwnershipLostError(params.recordId);
	return record;
};

export const renewIdempotencyLock = async (
	ctx: IdempotencyStoreContext,
	params: { recordId: string; lockToken: number },
): Promise<number> => {
	const lockedUntil = new Date(realClock.now().getTime() + DEFAULT_LOCK_MS);
	const record = await ctx.internalAdapter.updateIdempotencyRecordIfCurrent(
		params.recordId,
		new Date(params.lockToken),
		{ status: IdempotencyRecordStatus.PENDING, locked_until: lockedUntil },
	);
	if (!record) throw new IdempotencyOwnershipLostError(params.recordId);
	return lockedUntil.getTime();
};

// STRUCTURAL: returns either the caller's caught error value unchanged or a StoredErrorResponse for rethrow.
export const settleIdempotencyFailure = async (
	ctx: IdempotencySettleContext,
	params: {
		recordId: string;
		lockToken: number;
		error: unknown;
		requestId: string | undefined;
	},
): Promise<unknown> => {
	const response = errorResponse(
		params.error,
		params.requestId ?? newRequestId(),
		{ paymentRegistry: ctx.paymentRegistry },
	);
	const retry = response.body.error.agent?.retry;
	const releasesKey =
		response.status === 409 ||
		retry === "after_wait" ||
		retry === "same_request";
	try {
		if (releasesKey) {
			await ctx.internalAdapter.deleteIdempotencyRecordIfCurrent(
				params.recordId,
				new Date(params.lockToken),
			);
			return params.error;
		}
		const record = await ctx.internalAdapter.updateIdempotencyRecordIfCurrent(
			params.recordId,
			new Date(params.lockToken),
			{
				status: IdempotencyRecordStatus.FAILED,
				error_body: JSON.stringify(response.body),
				response_status: response.status,
				locked_until: null,
				failed_at: realClock.now(),
			},
		);
		if (!record) throw new IdempotencyOwnershipLostError(params.recordId);
		return new StoredErrorResponse(response.body, params.error);
	} catch (failure) {
		if (failure instanceof IdempotencyOwnershipLostError) throw failure;
		ctx.logger.error(
			failure instanceof Error ? failure : new Error(String(failure)),
			{
				action: releasesKey
					? "idempotency.release_failed"
					: "idempotency.store_failure_failed",
				outcome: "failed",
				request: { requestId: params.requestId ?? null },
				details: { idempotencyRecordId: params.recordId },
			},
		);
		return params.error;
	}
};

export const purgeExpiredIdempotencyRecords = async (
	ctx: {
		internalAdapter: Pick<InternalAdapter, "deleteExpiredIdempotencyRecords">;
	},
	params: { now: Date; batchSize: number; maxBatches: number },
): Promise<number> => {
	let purged = 0;
	for (let batch = 0; batch < params.maxBatches; batch++) {
		const deleted = await ctx.internalAdapter.deleteExpiredIdempotencyRecords(
			params.now,
			params.batchSize,
		);
		purged += deleted;
		if (deleted < params.batchSize) break;
	}
	return purged;
};

type IdempotencyReplay = Extract<IdempotencyClaim, { kind: "replay" }>;

const replayExistingRecord = (
	result: Exclude<IdempotencyAcquireResult, { kind: "acquired" }>,
): IdempotencyReplay => {
	switch (result.kind) {
		case "completed":
			return {
				kind: "replay",
				response: result.response,
				responseStatus: result.record.response_status,
			};
		case "in_progress":
			throw new IdempotencyInProgressError(result.record.scope);
		case "failed":
			// SAFETY: a failed record with a response status holds the envelope `settleIdempotencyFailure` stored.
			throw new StoredErrorResponse(result.error as ApiErrorEnvelope);
	}
};

export const claimIdempotencyRecord = async (
	ctx: IdempotencyStoreContext,
	params: AcquireParams,
): Promise<IdempotencyClaim> => {
	const result = await acquireIdempotencyRecord(ctx, params);
	if (result.kind !== "acquired") return replayExistingRecord(result);
	return {
		kind: "acquired",
		recordId: result.record.id,
		lockToken: result.record.locked_until!,
	};
};

export const findIdempotencyReplay = async (
	ctx: IdempotencyStoreContext,
	params: {
		scope: string;
		key: string;
		requestHash: string;
		legacyRequestHash?: string;
	},
): Promise<IdempotencyReplay | null> => {
	const existing = await getIdempotencyReplay(ctx, params);
	if (!existing) return null;
	if (
		existing.kind === "in_progress" &&
		existing.record.locked_until !== null &&
		existing.record.locked_until <= realClock.now().getTime()
	) {
		return null;
	}
	if (existing.kind === "failed" && existing.record.response_status === null) {
		return null;
	}
	return replayExistingRecord(existing);
};

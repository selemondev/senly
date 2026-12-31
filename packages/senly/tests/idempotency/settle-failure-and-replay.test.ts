import {
	ApiError,
	guidanceForErrorCode,
	IdempotencyInProgressError,
	IdempotencyKeyReuseError,
	IdempotencyOwnershipLostError,
	IdempotencyRecordExpiredError,
} from "@senly/errors";
import type { LogFieldInput } from "@senly/logger";
import {
	darajaApiErrors,
	MPESA_ERROR_SOURCE,
} from "@senly/provider/daraja/errors";
import { describe, expect, test, vi } from "vitest";

import { errorResponse, StoredErrorResponse } from "@/core/api/error-response";
import {
	claimIdempotencyRecord,
	completeIdempotencyRecord,
	findIdempotencyReplay,
	hashIdempotencyRequest,
	settleIdempotencyFailure,
} from "@/core/idempotency";
import type {
	IdempotencyRecord,
	IdempotencyRecordStatus,
} from "@/core/types/context";
import { createInactivePaymentRegistry } from "@/test-support/inactive-payment-registry";

type RecordPatch = Partial<{
	status: IdempotencyRecordStatus;
	response_body: string | null;
	response_status: number | null;
	error_body: string | null;
	locked_until: Date | null;
	completed_at: Date | null;
	failed_at: Date | null;
}>;

const toSeconds = (date: Date | null | undefined) =>
	date ? Math.floor(date.getTime() / 1000) : null;

class MemoryIdempotencyAdapter {
	records = new Map<string, IdempotencyRecord>();
	updateError: Error | null = null;
	deleteError: Error | null = null;
	private sequence = 0;

	seed(
		scope: string,
		key: string,
		patch: Partial<IdempotencyRecord> & { request_hash: string },
	): IdempotencyRecord {
		this.sequence += 1;
		const record: IdempotencyRecord = {
			id: `idem_${this.sequence}`,
			scope,
			key,
			status: "pending",
			response_body: null,
			response_status: null,
			error_body: null,
			locked_until: Date.now() + 60_000,
			completed_at: null,
			failed_at: null,
			expires_at: Math.floor(Date.now() / 1000) + 3600,
			created_at: 0,
			updated_at: 0,
			...patch,
		};
		this.records.set(`${scope}:${key}`, record);
		return record;
	}

	async createIdempotencyRecord(input: {
		scope: string;
		key: string;
		request_hash: string;
		status: IdempotencyRecordStatus;
		locked_until?: Date | null;
		expires_at: Date;
	}): Promise<IdempotencyRecord> {
		if (this.records.has(`${input.scope}:${input.key}`)) {
			throw Object.assign(new Error("duplicate key value"), { code: "23505" });
		}
		return this.seed(input.scope, input.key, {
			request_hash: input.request_hash,
			status: input.status,
			locked_until: input.locked_until?.getTime() ?? null,
			expires_at: toSeconds(input.expires_at) ?? 0,
		});
	}

	async findIdempotencyRecord(scope: string, key: string) {
		return this.records.get(`${scope}:${key}`) ?? null;
	}

	async updateIdempotencyRecord(recordId: string, data: RecordPatch) {
		const entry = [...this.records.entries()].find(
			([, record]) => record.id === recordId,
		);
		if (!entry) throw new Error(`missing ${recordId}`);
		const [mapKey, record] = entry;
		const updated: IdempotencyRecord = {
			...record,
			status: data.status ?? record.status,
			response_body:
				data.response_body === undefined
					? record.response_body
					: data.response_body,
			response_status:
				data.response_status === undefined
					? record.response_status
					: data.response_status,
			error_body:
				data.error_body === undefined ? record.error_body : data.error_body,
			locked_until:
				data.locked_until === undefined
					? record.locked_until
					: (data.locked_until?.getTime() ?? null),
			completed_at:
				data.completed_at === undefined
					? record.completed_at
					: toSeconds(data.completed_at),
			failed_at:
				data.failed_at === undefined
					? record.failed_at
					: toSeconds(data.failed_at),
		};
		this.records.set(mapKey, updated);
		return updated;
	}

	async updateIdempotencyRecordIfCurrent(
		recordId: string,
		currentLockedUntil: Date,
		data: RecordPatch,
	) {
		if (this.updateError) throw this.updateError;
		const record = [...this.records.values()].find(
			(candidate) => candidate.id === recordId,
		);
		if (
			!record ||
			record.status !== "pending" ||
			record.locked_until !== currentLockedUntil.getTime()
		) {
			return null;
		}
		return this.updateIdempotencyRecord(recordId, data);
	}

	async reclaimUnreplayableIdempotencyRecord(
		recordId: string,
		lockedUntil: Date,
	) {
		const record = [...this.records.values()].find(
			(candidate) => candidate.id === recordId,
		);
		if (record?.status !== "failed" || record.response_status !== null) {
			return null;
		}
		return this.updateIdempotencyRecord(recordId, {
			status: "pending",
			locked_until: lockedUntil,
			error_body: null,
			failed_at: null,
		});
	}

	async deleteIdempotencyRecordIfCurrent(
		recordId: string,
		currentLockedUntil: Date,
	) {
		if (this.deleteError) throw this.deleteError;
		const entry = [...this.records.entries()].find(
			([, record]) =>
				record.id === recordId &&
				record.status === "pending" &&
				record.locked_until === currentLockedUntil.getTime(),
		);
		if (!entry) return false;
		this.records.delete(entry[0]);
		return true;
	}
}

const scope = "refund.create:pi_1";
const requestHash = hashIdempotencyRequest({ amount: 100 });

type RefusalPremise = { status?: number; retry?: string };

const captureRejection = async <T>(
	promise: Promise<T>,
): Promise<Error | null> => {
	try {
		await promise;
		return null;
	} catch (error) {
		return error instanceof Error ? error : new Error(String(error));
	}
};

const contextFor = (adapter: MemoryIdempotencyAdapter) => {
	const logged: { error: Error | string; fields?: LogFieldInput }[] = [];
	return {
		logged,
		context: {
			internalAdapter: adapter,
			logger: {
				error: (error: Error | string, fields?: LogFieldInput) => {
					logged.push({ error, fields });
				},
			},
		},
	};
};

const claimOwner = async (adapter: MemoryIdempotencyAdapter, key: string) => {
	const { context } = contextFor(adapter);
	const claim = await claimIdempotencyRecord(context, {
		scope,
		key,
		requestHash,
	});
	if (claim.kind !== "acquired") throw new Error("expected acquisition");
	return claim;
};

const connectionLost = () =>
	Object.assign(new Error("Connection terminated unexpectedly"), {
		code: "ECONNRESET",
	});

describe("settleIdempotencyFailure when the store itself fails", () => {
	test("a refusal whose record cannot be stored resolves to the original error, logs once, and leaves the key pending", async () => {
		const adapter = new MemoryIdempotencyAdapter();
		const owner = await claimOwner(adapter, "idem_store_down");
		const { context, logged } = contextFor(adapter);
		const original = new ApiError(
			"Too much.",
			"REFUND_AMOUNT_EXCEEDS_PAYMENT",
			400,
		);
		expect(errorResponse(original, "req_x").status).toBe(400);
		adapter.updateError = connectionLost();

		const outcome = await settleIdempotencyFailure(context, {
			recordId: owner.recordId,
			lockToken: owner.lockToken,
			error: original,
			requestId: "req_store_down",
		});

		expect(outcome).toBe(original);
		expect(outcome).not.toBeInstanceOf(StoredErrorResponse);
		expect(logged).toHaveLength(1);
		expect(logged[0]?.error).toBe(adapter.updateError);
		expect(logged[0]?.fields).toMatchObject({
			outcome: "failed",
			request: { requestId: "req_store_down" },
			details: { idempotencyRecordId: owner.recordId },
		});
		const record = await adapter.findIdempotencyRecord(
			scope,
			"idem_store_down",
		);
		expect(record).toMatchObject({
			status: "pending",
			locked_until: owner.lockToken,
			error_body: null,
			response_status: null,
		});
	});

	test("a non-Error rejection is logged as an Error", async () => {
		const adapter = new MemoryIdempotencyAdapter();
		const owner = await claimOwner(adapter, "idem_string_reject");
		const { context, logged } = contextFor(adapter);
		const original = new ApiError(
			"Too much.",
			"REFUND_AMOUNT_EXCEEDS_PAYMENT",
			400,
		);
		vi.spyOn(adapter, "updateIdempotencyRecordIfCurrent").mockRejectedValue(
			"socket closed",
		);

		await expect(
			settleIdempotencyFailure(context, {
				recordId: owner.recordId,
				lockToken: owner.lockToken,
				error: original,
				requestId: "req_string",
			}),
		).resolves.toBe(original);
		expect(logged).toHaveLength(1);
		const loggedError = logged[0]?.error;
		expect(loggedError).toBeInstanceOf(Error);
		expect(loggedError instanceof Error ? loggedError.message : "").toBe(
			"socket closed",
		);
	});

	test.each([
		[
			"a 409",
			new ApiError(
				"A refund is already in flight.",
				"REFUND_ALREADY_IN_FLIGHT",
				409,
			),
			{ status: 409 },
		],
		[
			"an after_wait refusal",
			new ApiError("Try later.", "SERVICE_UNAVAILABLE", 503),
			{ retry: "after_wait" },
		],
		[
			"a same_request refusal",
			Object.assign(
				new ApiError("Not sent.", "payment_initiation_failed", 503),
				{
					guidance: guidanceForErrorCode(
						"payment_initiation_failed",
						MPESA_ERROR_SOURCE,
					),
				},
			),
			{ retry: "same_request" },
		],
	])(
		"%s whose key cannot be released resolves to the original error, logs once, and leaves the key pending",
		async (_label, original, premise: RefusalPremise) => {
			const adapter = new MemoryIdempotencyAdapter();
			const owner = await claimOwner(adapter, "idem_release_down");
			const { context, logged } = contextFor(adapter);
			const response = errorResponse(original, "req_x");
			const actual: RefusalPremise = {};
			if (premise.status) actual.status = response.status;
			if (premise.retry) actual.retry = response.body.error.agent?.retry;
			expect(actual).toEqual(premise);
			adapter.deleteError = connectionLost();

			const outcome = await settleIdempotencyFailure(context, {
				recordId: owner.recordId,
				lockToken: owner.lockToken,
				error: original,
				requestId: "req_release_down",
			});

			expect(outcome).toBe(original);
			expect(logged).toHaveLength(1);
			expect(logged[0]?.error).toBe(adapter.deleteError);
			expect(logged[0]?.fields).toMatchObject({
				request: { requestId: "req_release_down" },
				details: { idempotencyRecordId: owner.recordId },
			});
			expect(
				await adapter.findIdempotencyRecord(scope, "idem_release_down"),
			).toMatchObject({ status: "pending", locked_until: owner.lockToken });
		},
	);

	test("losing ownership still rejects instead of being logged away", async () => {
		const adapter = new MemoryIdempotencyAdapter();
		const owner = await claimOwner(adapter, "idem_lost");
		const { context, logged } = contextFor(adapter);

		await expect(
			settleIdempotencyFailure(context, {
				recordId: owner.recordId,
				lockToken: owner.lockToken - 1,
				error: new ApiError("Late.", "REFUND_AMOUNT_EXCEEDS_PAYMENT", 400),
				requestId: "req_lost",
			}),
		).rejects.toBeInstanceOf(IdempotencyOwnershipLostError);
		expect(logged).toHaveLength(0);
	});

	test("a retry after a store outage waits on the still-pending key instead of replaying a stale refusal", async () => {
		const adapter = new MemoryIdempotencyAdapter();
		const owner = await claimOwner(adapter, "idem_retry_after_outage");
		const { context } = contextFor(adapter);
		adapter.updateError = connectionLost();
		await settleIdempotencyFailure(context, {
			recordId: owner.recordId,
			lockToken: owner.lockToken,
			error: new ApiError("Too much.", "REFUND_AMOUNT_EXCEEDS_PAYMENT", 400),
			requestId: "req_outage",
		});
		adapter.updateError = null;

		await expect(
			claimIdempotencyRecord(context, {
				scope,
				key: "idem_retry_after_outage",
				requestHash,
			}),
		).rejects.toBeInstanceOf(IdempotencyInProgressError);
	});
});

describe("findIdempotencyReplay", () => {
	const find = (adapter: MemoryIdempotencyAdapter, key: string) =>
		findIdempotencyReplay(contextFor(adapter).context, {
			scope,
			key,
			requestHash,
		});

	test("provider guidance releases a retryable key and survives replay of a final refusal", async () => {
		const adapter = new MemoryIdempotencyAdapter();
		const context = {
			...contextFor(adapter).context,
			paymentRegistry: createInactivePaymentRegistry(),
		};
		const key = "idem_provider";
		const settle = async (error: ApiError) => {
			const owner = await claimOwner(adapter, key);
			return settleIdempotencyFailure(context, {
				recordId: owner.recordId,
				lockToken: owner.lockToken,
				error: error.forProvider(darajaApiErrors.providerId),
				requestId: "req_first",
			});
		};
		const token = darajaApiErrors.tokenFetchFailure();
		const retry = new ApiError(token.message, token.code, 500);
		expect(await settle(retry)).toBe(retry);
		expect(await adapter.findIdempotencyRecord(scope, key)).toBeNull();
		const final = darajaApiErrors.invalidResponse();
		expect(
			await settle(new ApiError(final.message, final.code, 502)),
		).toBeInstanceOf(StoredErrorResponse);
		const replay = await captureRejection(find(adapter, key));
		expect(errorResponse(replay, "req_second").body.error).toMatchObject({
			code: final.code,
			action: final.action,
			agent: final.agent,
			request_id: "req_first",
		});
	});

	test("returns null for a key nobody used", async () => {
		await expect(
			find(new MemoryIdempotencyAdapter(), "idem_none"),
		).resolves.toBeNull();
	});

	test("returns null for a pending record whose lock has expired", async () => {
		const adapter = new MemoryIdempotencyAdapter();
		adapter.seed(scope, "idem_stale_lock", {
			request_hash: requestHash,
			locked_until: Date.now() - 1_000,
		});

		await expect(find(adapter, "idem_stale_lock")).resolves.toBeNull();
	});

	test("returns null for a failed record that stored no response", async () => {
		const adapter = new MemoryIdempotencyAdapter();
		adapter.seed(scope, "idem_unreplayable", {
			request_hash: requestHash,
			status: "failed",
			locked_until: null,
			response_status: null,
		});

		await expect(find(adapter, "idem_unreplayable")).resolves.toBeNull();
	});

	test("replays a completed record with its stored body and status", async () => {
		const adapter = new MemoryIdempotencyAdapter();
		const owner = await claimOwner(adapter, "idem_done");
		await completeIdempotencyRecord(contextFor(adapter).context, {
			recordId: owner.recordId,
			lockToken: owner.lockToken,
			responseBody: { id: "re_1" },
			responseStatus: 201,
		});

		await expect(find(adapter, "idem_done")).resolves.toEqual({
			kind: "replay",
			response: { id: "re_1" },
			responseStatus: 201,
		});
	});

	test("throws in-progress for a pending record with a live lock", async () => {
		const adapter = new MemoryIdempotencyAdapter();
		await claimOwner(adapter, "idem_live");

		const refusal = await captureRejection(find(adapter, "idem_live"));

		expect(refusal).toBeInstanceOf(IdempotencyInProgressError);
		expect(errorResponse(refusal, "req").status).toBe(409);
		expect(errorResponse(refusal, "req").body.error.code).toBe(
			"IDEMPOTENCY_IN_PROGRESS",
		);
	});

	test("throws the stored envelope for a failed record that stored a response", async () => {
		const adapter = new MemoryIdempotencyAdapter();
		const owner = await claimOwner(adapter, "idem_failed");
		const stored = await settleIdempotencyFailure(contextFor(adapter).context, {
			recordId: owner.recordId,
			lockToken: owner.lockToken,
			error: new ApiError("Too much.", "REFUND_AMOUNT_EXCEEDS_PAYMENT", 400),
			requestId: "req_first",
		});
		expect(stored).toBeInstanceOf(StoredErrorResponse);

		const refusal = await captureRejection(find(adapter, "idem_failed"));

		expect(refusal).toBeInstanceOf(StoredErrorResponse);
		if (
			!(refusal instanceof StoredErrorResponse) ||
			!(stored instanceof StoredErrorResponse)
		) {
			throw new Error("expected StoredErrorResponse");
		}
		expect(refusal.envelope).toEqual(stored.envelope);
	});

	test("throws key reuse when the stored request differs, whatever the record state", async () => {
		for (const status of ["pending", "completed", "failed"] as const) {
			const adapter = new MemoryIdempotencyAdapter();
			adapter.seed(scope, "idem_reuse", {
				request_hash: hashIdempotencyRequest({ amount: 999 }),
				status,
				response_status: status === "pending" ? null : 201,
				locked_until: status === "pending" ? Date.now() - 1_000 : null,
			});

			await expect(find(adapter, "idem_reuse"), status).rejects.toBeInstanceOf(
				IdempotencyKeyReuseError,
			);
		}
	});

	test("throws expired when the record is past its expiry, even if completed", async () => {
		const adapter = new MemoryIdempotencyAdapter();
		adapter.seed(scope, "idem_expired", {
			request_hash: requestHash,
			status: "completed",
			response_body: JSON.stringify({ id: "re_1" }),
			response_status: 201,
			locked_until: null,
			expires_at: Math.floor(Date.now() / 1000) - 1,
		});

		await expect(find(adapter, "idem_expired")).rejects.toBeInstanceOf(
			IdempotencyRecordExpiredError,
		);
	});
});

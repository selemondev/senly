import {
	ApiError,
	IdempotencyInProgressError,
	IdempotencyKeyReuseError,
	IdempotencyOwnershipLostError,
} from "@senly/errors";
import { describe, expect, test } from "vitest";

import { StoredErrorResponse } from "@/core/api/error-response";
import {
	acquireIdempotencyRecord,
	claimIdempotencyRecord,
	completeIdempotencyRecord,
	hashIdempotencyRequest,
	settleIdempotencyFailure,
} from "@/core/idempotency";
import { buildDarajaStkEventFingerprint } from "@/core/providers/daraja/idempotency";
import type {
	IdempotencyRecord,
	IdempotencyRecordStatus,
} from "@/core/types/context";

class FakeIdempotencyAdapter {
	records = new Map<string, IdempotencyRecord>();
	created = 0;

	async createIdempotencyRecord(input: {
		scope: string;
		key: string;
		request_hash: string;
		status: IdempotencyRecordStatus;
		response_body?: string | null;
		response_status?: number | null;
		error_body?: string | null;
		locked_until?: Date | null;
		completed_at?: Date | null;
		failed_at?: Date | null;
		expires_at: Date;
	}): Promise<IdempotencyRecord> {
		const mapKey = `${input.scope}:${input.key}`;
		if (this.records.has(mapKey)) {
			throw Object.assign(
				new Error("duplicate key value violates unique constraint"),
				{ code: "23505" },
			);
		}

		this.created += 1;
		const now = Math.floor(Date.now() / 1000);
		const record: IdempotencyRecord = {
			id: `idem_${this.created}`,
			scope: input.scope,
			key: input.key,
			request_hash: input.request_hash,
			status: input.status,
			response_body: input.response_body ?? null,
			response_status: input.response_status ?? null,
			error_body: input.error_body ?? null,
			locked_until: input.locked_until ? input.locked_until.getTime() : null,
			completed_at: input.completed_at
				? Math.floor(input.completed_at.getTime() / 1000)
				: null,
			failed_at: input.failed_at
				? Math.floor(input.failed_at.getTime() / 1000)
				: null,
			expires_at: Math.floor(input.expires_at.getTime() / 1000),
			created_at: now,
			updated_at: now,
		};

		this.records.set(mapKey, record);
		return record;
	}

	async findIdempotencyRecord(scope: string, key: string) {
		return this.records.get(`${scope}:${key}`) ?? null;
	}

	async updateIdempotencyRecord(
		recordId: string,
		data: Partial<{
			status: IdempotencyRecordStatus;
			response_body: string | null;
			response_status: number | null;
			error_body: string | null;
			locked_until: Date | null;
			completed_at: Date | null;
			failed_at: Date | null;
			expires_at: Date;
		}>,
	) {
		const entry = [...this.records.entries()].find(
			([, record]) => record.id === recordId,
		);
		if (!entry) throw new Error(`missing ${recordId}`);

		const [key, record] = entry;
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
					: data.locked_until
						? data.locked_until.getTime()
						: null,
			completed_at:
				data.completed_at === undefined
					? record.completed_at
					: data.completed_at
						? Math.floor(data.completed_at.getTime() / 1000)
						: null,
			failed_at:
				data.failed_at === undefined
					? record.failed_at
					: data.failed_at
						? Math.floor(data.failed_at.getTime() / 1000)
						: null,
			expires_at: data.expires_at
				? Math.floor(data.expires_at.getTime() / 1000)
				: record.expires_at,
			updated_at: Math.floor(Date.now() / 1000),
		};
		this.records.set(key, updated);
		return updated;
	}

	async updateIdempotencyRecordIfCurrent(
		recordId: string,
		currentLockedUntil: Date,
		data: Parameters<FakeIdempotencyAdapter["updateIdempotencyRecord"]>[1],
	) {
		const record = [...this.records.values()].find(
			(candidate) => candidate.id === recordId,
		);
		if (!record) return null;
		if (record.status !== "pending") return null;
		if (record.locked_until !== currentLockedUntil.getTime()) {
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

const context = (adapter: FakeIdempotencyAdapter) => ({
	internalAdapter: adapter,
	logger: { error: () => {} },
});

describe("idempotency records", () => {
	test("normalizes request hashes independent of object key order", () => {
		expect(
			hashIdempotencyRequest({ amount: 100, metadata: { b: 2, a: 1 } }),
		).toBe(hashIdempotencyRequest({ metadata: { a: 1, b: 2 }, amount: 100 }));
	});

	test("completed duplicate returns the cached response", async () => {
		const adapter = new FakeIdempotencyAdapter();
		const requestHash = hashIdempotencyRequest({ amount: 100 });
		const first = await acquireIdempotencyRecord(context(adapter), {
			scope: "payment_intent.create:cus_1",
			key: "idem_1",
			requestHash,
		});
		expect(first.kind).toBe("acquired");

		if (first.kind !== "acquired") throw new Error("expected acquisition");
		await completeIdempotencyRecord(context(adapter), {
			recordId: first.record.id,
			lockToken: first.record.locked_until!,
			responseBody: { id: "pi_1" },
			responseStatus: 201,
		});

		const replay = await acquireIdempotencyRecord(context(adapter), {
			scope: "payment_intent.create:cus_1",
			key: "idem_1",
			requestHash,
		});

		expect(replay.kind).toBe("completed");
		if (replay.kind === "completed") {
			expect(replay.response).toEqual({ id: "pi_1" });
			expect(replay.record.response_status).toBe(201);
		}
	});

	test("same key with a different request hash is rejected", async () => {
		const adapter = new FakeIdempotencyAdapter();
		await acquireIdempotencyRecord(context(adapter), {
			scope: "payment_intent.create:cus_1",
			key: "idem_1",
			requestHash: hashIdempotencyRequest({ amount: 100 }),
		});

		await expect(
			acquireIdempotencyRecord(context(adapter), {
				scope: "payment_intent.create:cus_1",
				key: "idem_1",
				requestHash: hashIdempotencyRequest({ amount: 200 }),
			}),
		).rejects.toBeInstanceOf(IdempotencyKeyReuseError);
	});

	test("concurrent acquisition creates exactly one pending record", async () => {
		const adapter = new FakeIdempotencyAdapter();
		const attempts = await Promise.all(
			Array.from({ length: 50 }, () =>
				acquireIdempotencyRecord(context(adapter), {
					scope: "payment_intent.create:cus_1",
					key: "idem_concurrent",
					requestHash: hashIdempotencyRequest({ amount: 100 }),
				}),
			),
		);

		expect(
			attempts.filter((attempt) => attempt.kind === "acquired"),
		).toHaveLength(1);
		expect(
			attempts.filter((attempt) => attempt.kind === "in_progress"),
		).toHaveLength(49);
		expect(adapter.created).toBe(1);
	});

	test("expired pending lock can be reacquired safely", async () => {
		const adapter = new FakeIdempotencyAdapter();
		const requestHash = hashIdempotencyRequest({ amount: 100 });
		const first = await acquireIdempotencyRecord(context(adapter), {
			scope: "payment_intent.create:cus_1",
			key: "idem_stuck",
			requestHash,
			lockedUntil: new Date(Date.now() - 1_000),
		});
		expect(first.kind).toBe("acquired");

		const retry = await acquireIdempotencyRecord(context(adapter), {
			scope: "payment_intent.create:cus_1",
			key: "idem_stuck",
			requestHash,
			lockedUntil: new Date(Date.now() + 60_000),
		});

		expect(retry.kind).toBe("acquired");
		if (retry.kind === "acquired") {
			expect(retry.record.locked_until).toBeGreaterThan(Date.now());
		}
		expect(adapter.created).toBe(1);
	});

	test("concurrent retries of an expired pending lock reacquire once", async () => {
		const adapter = new FakeIdempotencyAdapter();
		const requestHash = hashIdempotencyRequest({ amount: 100 });
		await acquireIdempotencyRecord(context(adapter), {
			scope: "payment_intent.create:cus_1",
			key: "idem_stuck_parallel",
			requestHash,
			lockedUntil: new Date(Date.now() - 1_000),
		});

		const attempts = await Promise.all(
			Array.from({ length: 10 }, () =>
				acquireIdempotencyRecord(context(adapter), {
					scope: "payment_intent.create:cus_1",
					key: "idem_stuck_parallel",
					requestHash,
					lockedUntil: new Date(Date.now() + 60_000),
				}),
			),
		);

		expect(
			attempts.filter((attempt) => attempt.kind === "acquired"),
		).toHaveLength(1);
		expect(
			attempts.filter((attempt) => attempt.kind === "in_progress"),
		).toHaveLength(9);
		expect(adapter.created).toBe(1);
	});

	test("stale completion is rejected after a legitimate takeover", async () => {
		const adapter = new FakeIdempotencyAdapter();
		const requestHash = hashIdempotencyRequest({ amount: 100 });
		const scope = "payment_intent.create:cus_1";
		const key = "idem_stale_complete";

		const ownerA = await acquireIdempotencyRecord(context(adapter), {
			scope,
			key,
			requestHash,
			lockedUntil: new Date(Date.now() - 1_000),
		});
		if (ownerA.kind !== "acquired") throw new Error("expected A acquisition");
		const tokenA = ownerA.record.locked_until!;

		const ownerB = await acquireIdempotencyRecord(context(adapter), {
			scope,
			key,
			requestHash,
			lockedUntil: new Date(Date.now() + 60_000),
		});
		if (ownerB.kind !== "acquired") throw new Error("expected B takeover");
		const tokenB = ownerB.record.locked_until!;
		expect(tokenB).not.toBe(tokenA);

		await expect(
			completeIdempotencyRecord(context(adapter), {
				recordId: ownerA.record.id,
				lockToken: tokenA,
				responseBody: { id: "pi_stale" },
				responseStatus: 201,
			}),
		).rejects.toBeInstanceOf(IdempotencyOwnershipLostError);

		const completed = await completeIdempotencyRecord(context(adapter), {
			recordId: ownerB.record.id,
			lockToken: tokenB,
			responseBody: { id: "pi_winner" },
			responseStatus: 201,
		});
		expect(completed.status).toBe("completed");
	});

	test("stale failure is rejected after a legitimate takeover", async () => {
		const adapter = new FakeIdempotencyAdapter();
		const requestHash = hashIdempotencyRequest({ amount: 100 });
		const scope = "refund.create:pi_1";
		const key = "idem_stale_fail";

		const ownerA = await acquireIdempotencyRecord(context(adapter), {
			scope,
			key,
			requestHash,
			lockedUntil: new Date(Date.now() - 1_000),
		});
		if (ownerA.kind !== "acquired") throw new Error("expected A acquisition");
		const tokenA = ownerA.record.locked_until!;

		const ownerB = await acquireIdempotencyRecord(context(adapter), {
			scope,
			key,
			requestHash,
			lockedUntil: new Date(Date.now() + 60_000),
		});
		if (ownerB.kind !== "acquired") throw new Error("expected B takeover");
		const tokenB = ownerB.record.locked_until!;

		await expect(
			settleIdempotencyFailure(context(adapter), {
				recordId: ownerA.record.id,
				lockToken: tokenA,
				error: new ApiError("Stale.", "REFUND_AMOUNT_EXCEEDS_PAYMENT", 400),
				requestId: "req_stale",
			}),
		).rejects.toBeInstanceOf(IdempotencyOwnershipLostError);

		await settleIdempotencyFailure(context(adapter), {
			recordId: ownerB.record.id,
			lockToken: tokenB,
			error: new ApiError("Legit.", "REFUND_AMOUNT_EXCEEDS_PAYMENT", 400),
			requestId: "req_legit",
		});
		expect((await adapter.findIdempotencyRecord(scope, key))?.status).toBe(
			"failed",
		);
	});

	test("concurrent takeover yields exactly one current owner", async () => {
		const adapter = new FakeIdempotencyAdapter();
		const requestHash = hashIdempotencyRequest({ amount: 100 });
		const scope = "payment_intent.create:cus_1";
		const key = "idem_concurrent_takeover";

		await acquireIdempotencyRecord(context(adapter), {
			scope,
			key,
			requestHash,
			lockedUntil: new Date(Date.now() - 1_000),
		});

		const attempts = await Promise.all(
			Array.from({ length: 10 }, () =>
				acquireIdempotencyRecord(context(adapter), {
					scope,
					key,
					requestHash,
					lockedUntil: new Date(Date.now() + 60_000),
				}),
			),
		);

		expect(
			attempts.filter((attempt) => attempt.kind === "acquired"),
		).toHaveLength(1);
		expect(
			attempts.filter((attempt) => attempt.kind === "in_progress"),
		).toHaveLength(9);
		expect(adapter.created).toBe(1);
	});
});

describe("claimIdempotencyRecord", () => {
	const scope = "refund.create:pi_1";
	const requestHash = hashIdempotencyRequest({ amount: 100 });

	const claimOwner = async (adapter: FakeIdempotencyAdapter, key: string) => {
		const claim = await claimIdempotencyRecord(context(adapter), {
			scope,
			key,
			requestHash,
		});
		if (claim.kind !== "acquired") throw new Error("expected acquisition");
		return claim;
	};

	test("hands the handler the record id and lock token it acquired", async () => {
		const adapter = new FakeIdempotencyAdapter();
		const claim = await claimOwner(adapter, "idem_claim");
		const stored = [...adapter.records.values()][0];
		expect(claim).toEqual({
			kind: "acquired",
			recordId: stored?.id,
			lockToken: stored?.locked_until,
		});
	});

	test("replays a completed key with its stored status", async () => {
		const adapter = new FakeIdempotencyAdapter();
		const owner = await claimOwner(adapter, "idem_claim_done");
		await completeIdempotencyRecord(context(adapter), {
			recordId: owner.recordId,
			lockToken: owner.lockToken,
			responseBody: { id: "re_1" },
			responseStatus: 201,
		});

		await expect(
			claimIdempotencyRecord(context(adapter), {
				scope,
				key: "idem_claim_done",
				requestHash,
			}),
		).resolves.toEqual({
			kind: "replay",
			response: { id: "re_1" },
			responseStatus: 201,
		});
	});

	test("refuses a key another request still holds", async () => {
		const adapter = new FakeIdempotencyAdapter();
		await claimOwner(adapter, "idem_claim_busy");

		await expect(
			claimIdempotencyRecord(context(adapter), {
				scope,
				key: "idem_claim_busy",
				requestHash,
			}),
		).rejects.toBeInstanceOf(IdempotencyInProgressError);
	});

	test("replays the refusal a failed request stored", async () => {
		const adapter = new FakeIdempotencyAdapter();
		const owner = await claimOwner(adapter, "idem_claim_failed");
		const stored = await settleIdempotencyFailure(context(adapter), {
			recordId: owner.recordId,
			lockToken: owner.lockToken,
			error: new ApiError("Too much.", "REFUND_AMOUNT_EXCEEDS_PAYMENT", 400),
			requestId: "req_first",
		});

		let replay: Error | null = null;
		try {
			await claimIdempotencyRecord(context(adapter), {
				scope,
				key: "idem_claim_failed",
				requestHash,
			});
		} catch (error) {
			replay = error instanceof Error ? error : new Error(String(error));
		}

		expect(replay).toBeInstanceOf(StoredErrorResponse);
		expect(stored).toBeInstanceOf(StoredErrorResponse);
		if (
			!(replay instanceof StoredErrorResponse) ||
			!(stored instanceof StoredErrorResponse)
		) {
			throw new Error("expected StoredErrorResponse");
		}
		expect(replay.envelope).toEqual(stored.envelope);
	});

	test("frees a key whose refusal tells the client to send the same request again", async () => {
		const adapter = new FakeIdempotencyAdapter();
		const owner = await claimOwner(adapter, "idem_claim_busy_refund");
		await settleIdempotencyFailure(context(adapter), {
			recordId: owner.recordId,
			lockToken: owner.lockToken,
			error: new ApiError("In flight.", "REFUND_ALREADY_IN_FLIGHT", 409),
			requestId: "req_first",
		});

		const retry = await claimIdempotencyRecord(context(adapter), {
			scope,
			key: "idem_claim_busy_refund",
			requestHash,
		});

		expect(retry.kind).toBe("acquired");
	});

	test("re-runs a key that failed before refusals were stored", async () => {
		const adapter = new FakeIdempotencyAdapter();
		await adapter.createIdempotencyRecord({
			scope,
			key: "idem_claim_legacy",
			request_hash: requestHash,
			status: "failed",
			error_body: JSON.stringify({ message: "refund already in flight" }),
			failed_at: new Date(),
			expires_at: new Date(Date.now() + 60_000),
		});

		const retry = await claimIdempotencyRecord(context(adapter), {
			scope,
			key: "idem_claim_legacy",
			requestHash,
		});

		expect(retry.kind).toBe("acquired");
	});

	test("gives exactly one of many concurrent claims the handler", async () => {
		const adapter = new FakeIdempotencyAdapter();
		const claims = await Promise.allSettled(
			Array.from({ length: 20 }, () =>
				claimIdempotencyRecord(context(adapter), {
					scope,
					key: "idem_claim_race",
					requestHash,
				}),
			),
		);

		const acquired = claims.filter(
			(claim) =>
				claim.status === "fulfilled" && claim.value.kind === "acquired",
		);
		const refused = claims.filter(
			(claim) =>
				claim.status === "rejected" &&
				claim.reason instanceof IdempotencyInProgressError,
		);
		expect(acquired).toHaveLength(1);
		expect(refused).toHaveLength(19);
	});
});

describe("Daraja callback idempotency", () => {
	test("fingerprint is stable for the same terminal callback", () => {
		const callback = {
			merchant_request_id: "mr_1",
			checkout_request_id: "ws_CO_1",
			result_code: 0,
			result_desc: "Success",
			success: true,
			amount: 100,
			provider_receipt_number: "QBC123",
			transaction_date: "20260514101010",
			phone_number: "254712345678",
		};

		expect(buildDarajaStkEventFingerprint(callback)).toBe(
			buildDarajaStkEventFingerprint({ ...callback }),
		);
	});

	test("success and failure callbacks do not share a fingerprint", () => {
		const success = buildDarajaStkEventFingerprint({
			merchant_request_id: "mr_1",
			checkout_request_id: "ws_CO_1",
			result_code: 0,
			result_desc: "Success",
			success: true,
			provider_receipt_number: "QBC123",
		});
		const failure = buildDarajaStkEventFingerprint({
			merchant_request_id: "mr_1",
			checkout_request_id: "ws_CO_1",
			result_code: 1032,
			result_desc: "Canceled",
			success: false,
		});

		expect(success).not.toBe(failure);
	});
});

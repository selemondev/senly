import { ApiError } from "@senly/errors";
import { describe, expect, it } from "vitest";

import { IdempotencyRecordStatus } from "../../src/idempotency_record/idempotency_record.machine.js";
import {
	canTransitionIdempotencyRecord,
	idempotencyRecordLifecycle,
	transitionIdempotencyRecord,
} from "../../src/idempotency_record/idempotency_record.transition.machine.js";

describe("idempotencyRecordLifecycle", () => {
	it("settles a pending record as completed or failed", () => {
		expect(
			transitionIdempotencyRecord(IdempotencyRecordStatus.PENDING, {
				type: "COMPLETE",
			}),
		).toBe(IdempotencyRecordStatus.COMPLETED);
		expect(
			transitionIdempotencyRecord(IdempotencyRecordStatus.PENDING, {
				type: "FAIL",
			}),
		).toBe(IdempotencyRecordStatus.FAILED);
	});

	it("keeps a pending record pending when its expired lock is reclaimed", () => {
		expect(
			transitionIdempotencyRecord(IdempotencyRecordStatus.PENDING, {
				type: "RECLAIM_EXPIRED_LOCK",
			}),
		).toBe(IdempotencyRecordStatus.PENDING);
	});

	it("reopens a failed record with no stored response as pending", () => {
		expect(
			transitionIdempotencyRecord(IdempotencyRecordStatus.FAILED, {
				type: "RECLAIM_UNREPLAYABLE",
			}),
		).toBe(IdempotencyRecordStatus.PENDING);
	});

	it("never changes a completed record", () => {
		for (const type of [
			"RECLAIM_EXPIRED_LOCK",
			"COMPLETE",
			"FAIL",
			"RECLAIM_UNREPLAYABLE",
		] as const) {
			expect(
				canTransitionIdempotencyRecord(IdempotencyRecordStatus.COMPLETED, {
					type,
				}),
			).toBe(false);
		}
		expect(() =>
			transitionIdempotencyRecord(IdempotencyRecordStatus.COMPLETED, {
				type: "FAIL",
			}),
		).toThrow(ApiError);
	});

	it("lets only the lock holder of a pending record settle it", () => {
		for (const type of ["RECLAIM_EXPIRED_LOCK", "COMPLETE", "FAIL"] as const) {
			expect(idempotencyRecordLifecycle.sources({ type })).toEqual([
				IdempotencyRecordStatus.PENDING,
			]);
		}
		expect(
			idempotencyRecordLifecycle.sources({ type: "RECLAIM_UNREPLAYABLE" }),
		).toEqual([IdempotencyRecordStatus.FAILED]);
	});
});

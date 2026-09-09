/**
 * Real-Postgres fencing tests for idempotency ownership.
 *
 * Proves the two audited invariants against the actual database:
 *  1. a stale owner cannot complete/fail after a legitimate takeover, and
 *  2. a stale completion inside a transaction rolls the whole transaction back.
 *
 *   node --import tsx --test src/core/idempotency/idempotency-fencing.integration.test.ts
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { IdempotencyOwnershipLostError } from "@senly/errors";

import { runWithTransaction } from "@/core/context";
import {
	acquireIdempotencyRecord,
	completeIdempotencyRecord,
	failIdempotencyRecord,
	hashIdempotencyRequest,
} from "@/core/idempotency/index";
import type { IdempotencyRecord } from "@/core/types/context";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

describe(
	"idempotency ownership fencing (real Postgres)",
	{
		skip: skip ?? false,
	},
	() => {
		let database: TestDatabase;

		before(async () => {
			database = await createTestDatabase();
		});

		after(async () => {
			await database.teardown();
		});

		beforeEach(async () => {
			await database.reset();
		});

		const ctx = () => ({ internalAdapter: database.internalAdapter });
		const scope = "payment_intent.create:cus_1";
		const requestHash = hashIdempotencyRequest({ amount: 100 });
		const acquired = (
			result: Awaited<ReturnType<typeof acquireIdempotencyRecord>>,
		) => {
			assert.equal(result.kind, "acquired");
			return result as { kind: "acquired"; record: IdempotencyRecord };
		};

		it("fences a stale completion after a legitimate takeover", async () => {
			const ownerA = acquired(
				await acquireIdempotencyRecord(ctx(), {
					scope,
					key: "idem_fence",
					requestHash,
					lockedUntil: new Date(Date.now() - 1_000),
				}),
			);
			const tokenA = ownerA.record.locked_until!;

			const ownerB = acquired(
				await acquireIdempotencyRecord(ctx(), {
					scope,
					key: "idem_fence",
					requestHash,
					lockedUntil: new Date(Date.now() + 60_000),
				}),
			);
			const tokenB = ownerB.record.locked_until!;
			assert.notEqual(tokenB, tokenA);

			await assert.rejects(
				completeIdempotencyRecord(ctx(), {
					recordId: ownerA.record.id,
					lockToken: tokenA,
					responseBody: { id: "pi_stale" },
					responseStatus: 201,
				}),
				IdempotencyOwnershipLostError,
			);

			const completed = await completeIdempotencyRecord(ctx(), {
				recordId: ownerB.record.id,
				lockToken: tokenB,
				responseBody: { id: "pi_winner" },
				responseStatus: 201,
			});
			assert.equal(completed.status, "completed");
		});

		it("fences a stale failure after a legitimate takeover", async () => {
			const ownerA = acquired(
				await acquireIdempotencyRecord(ctx(), {
					scope,
					key: "idem_fence_fail",
					requestHash,
					lockedUntil: new Date(Date.now() - 1_000),
				}),
			);
			const tokenA = ownerA.record.locked_until!;

			const ownerB = acquired(
				await acquireIdempotencyRecord(ctx(), {
					scope,
					key: "idem_fence_fail",
					requestHash,
					lockedUntil: new Date(Date.now() + 60_000),
				}),
			);
			const tokenB = ownerB.record.locked_until!;

			await assert.rejects(
				failIdempotencyRecord(ctx(), {
					recordId: ownerA.record.id,
					lockToken: tokenA,
					errorBody: { message: "stale" },
				}),
				IdempotencyOwnershipLostError,
			);

			const failed = await failIdempotencyRecord(ctx(), {
				recordId: ownerB.record.id,
				lockToken: tokenB,
				errorBody: { message: "legit" },
			});
			assert.equal(failed.status, "failed");
		});

		it("rolls back the enclosing transaction when a stale completion throws", async () => {
			const ownerA = acquired(
				await acquireIdempotencyRecord(ctx(), {
					scope,
					key: "idem_rollback",
					requestHash,
					lockedUntil: new Date(Date.now() - 1_000),
				}),
			);
			const tokenA = ownerA.record.locked_until!;

			// A later worker takes over, rotating the generation.
			await acquireIdempotencyRecord(ctx(), {
				scope,
				key: "idem_rollback",
				requestHash,
				lockedUntil: new Date(Date.now() + 60_000),
			});

			await assert.rejects(
				runWithTransaction(database.adapter, async () => {
					// A durable write that must not survive the stale completion.
					await database.internalAdapter.createIdempotencyRecord({
						scope: "other:scope",
						key: "rolled_back",
						request_hash: requestHash,
						status: "pending",
						locked_until: new Date(Date.now() + 60_000),
						expires_at: new Date(Date.now() + 86_400_000),
					});
					await completeIdempotencyRecord(ctx(), {
						recordId: ownerA.record.id,
						lockToken: tokenA,
						responseBody: { id: "pi_never" },
						responseStatus: 201,
					});
				}),
				IdempotencyOwnershipLostError,
			);

			const rolledBack = await database.internalAdapter.findIdempotencyRecord(
				"other:scope",
				"rolled_back",
			);
			assert.equal(rolledBack, null);
		});

		it("an actually abandoned record can still be taken over", async () => {
			const ownerA = acquired(
				await acquireIdempotencyRecord(ctx(), {
					scope,
					key: "idem_recover",
					requestHash,
					lockedUntil: new Date(Date.now() - 1_000),
				}),
			);

			const ownerB = acquired(
				await acquireIdempotencyRecord(ctx(), {
					scope,
					key: "idem_recover",
					requestHash,
					lockedUntil: new Date(Date.now() + 60_000),
				}),
			);

			assert.equal(ownerB.record.id, ownerA.record.id);
			assert.ok(ownerB.record.locked_until! > ownerA.record.locked_until!);
		});
	},
);

import { ApiError, IdempotencyOwnershipLostError } from "@senly/errors";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { runWithTransaction } from "@/core/context";
import {
	acquireIdempotencyRecord,
	completeIdempotencyRecord,
	hashIdempotencyRequest,
	renewIdempotencyLock,
	settleIdempotencyFailure,
} from "@/core/idempotency/index";
import type { IdempotencyRecord } from "@/core/types/context";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"idempotency ownership fencing (real Postgres)",
	() => {
		let database: TestDatabase;

		beforeAll(async () => {
			database = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			await database?.teardown();
		});

		beforeEach(async () => {
			await database.reset();
		});

		const ctx = () => ({
			internalAdapter: database.internalAdapter,
			logger: { error: () => {} },
		});
		const scope = "payment_intent.create:cus_1";
		const requestHash = hashIdempotencyRequest({ amount: 100 });
		const acquired = (
			result: Awaited<ReturnType<typeof acquireIdempotencyRecord>>,
		) => {
			expect(result.kind).toBe("acquired");
			return result as { kind: "acquired"; record: IdempotencyRecord };
		};

		test("fences a stale completion after a legitimate takeover", async () => {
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
			expect(tokenB).not.toBe(tokenA);

			await expect(
				completeIdempotencyRecord(ctx(), {
					recordId: ownerA.record.id,
					lockToken: tokenA,
					responseBody: { id: "pi_stale" },
					responseStatus: 201,
				}),
			).rejects.toBeInstanceOf(IdempotencyOwnershipLostError);

			const completed = await completeIdempotencyRecord(ctx(), {
				recordId: ownerB.record.id,
				lockToken: tokenB,
				responseBody: { id: "pi_winner" },
				responseStatus: 201,
			});
			expect(completed.status).toBe("completed");
		});

		test("fences a stale failure after a legitimate takeover", async () => {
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

			await expect(
				settleIdempotencyFailure(ctx(), {
					recordId: ownerA.record.id,
					lockToken: tokenA,
					error: new ApiError("Stale.", "VALIDATION_ERROR", 400),
					requestId: "req_stale",
				}),
			).rejects.toBeInstanceOf(IdempotencyOwnershipLostError);

			await settleIdempotencyFailure(ctx(), {
				recordId: ownerB.record.id,
				lockToken: tokenB,
				error: new ApiError("Legit.", "VALIDATION_ERROR", 400),
				requestId: "req_legit",
			});
			const failed = await database.internalAdapter.findIdempotencyRecord(
				scope,
				"idem_fence_fail",
			);
			expect(failed?.status).toBe("failed");
		});

		test("a renewed lock fences the token it replaced", async () => {
			const owner = acquired(
				await acquireIdempotencyRecord(ctx(), {
					scope,
					key: "idem_renew",
					requestHash,
					lockedUntil: new Date(Date.now() + 1_000),
				}),
			);
			const original = owner.record.locked_until!;

			const renewed = await renewIdempotencyLock(ctx(), {
				recordId: owner.record.id,
				lockToken: original,
			});

			expect(renewed).toBeGreaterThan(original);
			await expect(
				completeIdempotencyRecord(ctx(), {
					recordId: owner.record.id,
					lockToken: original,
					responseBody: { id: "pi_old_token" },
					responseStatus: 200,
				}),
			).rejects.toBeInstanceOf(IdempotencyOwnershipLostError);
			const completed = await completeIdempotencyRecord(ctx(), {
				recordId: owner.record.id,
				lockToken: renewed,
				responseBody: { id: "pi_renewed" },
				responseStatus: 200,
			});
			expect(completed.status).toBe("completed");
		});

		test("refuses to renew a lock another request took over", async () => {
			const ownerA = acquired(
				await acquireIdempotencyRecord(ctx(), {
					scope,
					key: "idem_renew_lost",
					requestHash,
					lockedUntil: new Date(Date.now() - 1_000),
				}),
			);
			const ownerB = acquired(
				await acquireIdempotencyRecord(ctx(), {
					scope,
					key: "idem_renew_lost",
					requestHash,
					lockedUntil: new Date(Date.now() + 60_000),
				}),
			);

			await expect(
				renewIdempotencyLock(ctx(), {
					recordId: ownerA.record.id,
					lockToken: ownerA.record.locked_until!,
				}),
			).rejects.toBeInstanceOf(IdempotencyOwnershipLostError);
			const completed = await completeIdempotencyRecord(ctx(), {
				recordId: ownerB.record.id,
				lockToken: ownerB.record.locked_until!,
				responseBody: { id: "pi_winner" },
				responseStatus: 200,
			});
			expect(completed.status).toBe("completed");
		});

		test("rolls back the enclosing transaction when a stale completion throws", async () => {
			const ownerA = acquired(
				await acquireIdempotencyRecord(ctx(), {
					scope,
					key: "idem_rollback",
					requestHash,
					lockedUntil: new Date(Date.now() - 1_000),
				}),
			);
			const tokenA = ownerA.record.locked_until!;

			await acquireIdempotencyRecord(ctx(), {
				scope,
				key: "idem_rollback",
				requestHash,
				lockedUntil: new Date(Date.now() + 60_000),
			});

			await expect(
				runWithTransaction(database.adapter, async () => {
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
			).rejects.toBeInstanceOf(IdempotencyOwnershipLostError);

			const rolledBack = await database.internalAdapter.findIdempotencyRecord(
				"other:scope",
				"rolled_back",
			);
			expect(rolledBack).toBeNull();
		});

		test("an actually abandoned record can still be taken over", async () => {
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

			expect(ownerB.record.id).toBe(ownerA.record.id);
			expect(ownerB.record.locked_until!).toBeGreaterThan(
				ownerA.record.locked_until!,
			);
		});
	},
);

/**
 * Ledger conservation reconciliation — real-Postgres integration test.
 *
 * Proves the read side (R4/F3): the aggregate check passes on a ledger the writer built,
 * and — crucially — CATCHES a conservation breach injected by RAW SQL that bypasses
 * `postLedgerGroup`'s write-time guard. That injection models the exact scenarios the
 * write-time guard cannot cover: a future code bug, a manual DB edit, or a partial write.
 *
 *   node --import tsx --test src/core/ledger/ledger-reconciliation.integration.test.ts
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import {
	checkLedgerConservation,
	readLedgerLegs,
} from "@/core/ledger/ledger-reconciliation";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import { paymentCapturedPosting } from "@/core/ledger/postings";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

describe(
	"ledger conservation reconciliation (real Postgres)",
	{
		skip: skip ?? false,
	},
	() => {
		let kit: TestDatabase;

		before(async () => {
			kit = await createTestDatabase();
		});
		after(async () => {
			await kit?.teardown();
		});
		beforeEach(async () => {
			await kit.reset();
		});

		it("reports no violations on an empty ledger", async () => {
			assert.deepEqual(await checkLedgerConservation(kit.adapter), []);
		});

		it("reads back exactly what the writer posted, balanced", async () => {
			await postLedgerGroup(
				kit.adapter,
				paymentCapturedPosting({ amount: 1500, sourceId: "pi_a" }),
			);
			await postLedgerGroup(
				kit.adapter,
				paymentCapturedPosting({ amount: 2500, sourceId: "pi_b" }),
			);
			await postLedgerGroup(
				kit.adapter,
				paymentCapturedPosting({ amount: 999, sourceId: "pi_c" }),
			);

			const legs = await readLedgerLegs(kit.adapter);
			assert.equal(legs.length, 6, "three balanced groups => six legs");
			assert.ok(
				legs.every((leg) => Number.isInteger(leg.amount) && leg.amount > 0),
			);

			const violations = await checkLedgerConservation(kit.adapter);
			assert.deepEqual(
				violations,
				[],
				"a writer-built ledger must reconcile clean",
			);
		});

		it("CATCHES an unbalanced group injected past the writer's guard", async () => {
			// A legitimate, balanced group first.
			await postLedgerGroup(
				kit.adapter,
				paymentCapturedPosting({ amount: 1500, sourceId: "pi_ok" }),
			);

			// Raw-SQL injection that the writer would have rejected: debits (1000) != credits (500).
			// entry_group_id is a uuid column, so use a valid uuid literal.
			const badGroup = "00000000-0000-4000-8000-000000000001";
			await kit.pool.query(
				`insert into ledger_entries
         (id, entry_group_id, account, direction, amount, currency, source_type, source_id)
       values
         (gen_random_uuid(), $1, 'REVENUE',        'DEBIT',  1000, 'KES', 'manual', 'tamper'),
         (gen_random_uuid(), $1, 'MPESA_CLEARING', 'CREDIT',  500, 'KES', 'manual', 'tamper')`,
				[badGroup],
			);

			const violations = await checkLedgerConservation(kit.adapter);
			const balanceViolation = violations.find(
				(v) =>
					v.invariant === "I1_CONSERVATION" && v.detail.includes("balance"),
			);
			assert.ok(
				balanceViolation,
				"the aggregate check must flag the injected imbalance",
			);
			assert.equal(
				(balanceViolation.evidence as { entryGroupId: string }).entryGroupId,
				badGroup,
				"the violation must name the tampered group",
			);

			// The legitimate (balanced) group must NOT be implicated: every violation names
			// the tampered group.
			assert.ok(
				violations.every(
					(v) =>
						(v.evidence as { entryGroupId?: string }).entryGroupId === badGroup,
				),
				"only the tampered group is flagged",
			);
		});

		it("CATCHES a lone (single-leg) group injected past the writer", async () => {
			await kit.pool.query(
				`insert into ledger_entries
         (id, entry_group_id, account, direction, amount, currency, source_type, source_id)
       values (gen_random_uuid(), '00000000-0000-4000-8000-000000000002', 'REVENUE', 'DEBIT', 700, 'KES', 'manual', 'lone')`,
			);
			const violations = await checkLedgerConservation(kit.adapter);
			assert.ok(
				violations.some((v) => v.detail.includes("fewer than two legs")),
				"a single-leg group is an orphaned leg — must be flagged",
			);
			assert.ok(
				violations.some((v) => v.detail.includes("balance")),
				"a lone debit also fails the balance check",
			);
		});
	},
);

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import { paymentCapturedPosting } from "@/core/ledger/postings";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"ledger conservation reconciliation (real Postgres)",
	() => {
		let kit: TestDatabase;

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120_000);
		afterAll(async () => {
			await kit?.teardown();
		});
		beforeEach(async () => {
			await kit.reset();
		});

		test("reports no violations on an empty ledger", async () => {
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});

		test("reads back exactly what the writer posted, balanced", async () => {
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

			const { rows: legs } = await kit.pool.query<{ amount: number }>(
				"select amount from ledger_entries",
			);
			expect(legs.length, "three balanced groups => six legs").toBe(6);
			expect(
				legs.every((leg) => Number.isInteger(leg.amount) && leg.amount > 0),
			).toBe(true);

			const violations = await checkLedgerConservation(kit.adapter);
			expect(violations, "a writer-built ledger must reconcile clean").toEqual(
				[],
			);
		});

		test("CATCHES an unbalanced group injected past the writer's guard", async () => {
			await postLedgerGroup(
				kit.adapter,
				paymentCapturedPosting({ amount: 1500, sourceId: "pi_ok" }),
			);

			// Debits (1000) != credits (500), which the writer would reject; entry_group_id is a uuid column.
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
			expect(
				balanceViolation,
				"the aggregate check must flag the injected imbalance",
			).toBeDefined();
			expect(
				(balanceViolation?.evidence as { entryGroupId?: string } | undefined)
					?.entryGroupId,
				"the violation must name the tampered group",
			).toBe(badGroup);

			expect(
				violations.every(
					(v) =>
						(v.evidence as { entryGroupId?: string }).entryGroupId === badGroup,
				),
				"only the tampered group is flagged",
			).toBe(true);
		});

		test("CATCHES a lone (single-leg) group injected past the writer", async () => {
			await kit.pool.query(
				`insert into ledger_entries
         (id, entry_group_id, account, direction, amount, currency, source_type, source_id)
       values (gen_random_uuid(), '00000000-0000-4000-8000-000000000002', 'REVENUE', 'DEBIT', 700, 'KES', 'manual', 'lone')`,
			);
			const violations = await checkLedgerConservation(kit.adapter);
			expect(
				violations.some((v) => v.detail.includes("fewer than two legs")),
				"a single-leg group is an orphaned leg — must be flagged",
			).toBe(true);
			expect(
				violations.some((v) => v.detail.includes("balance")),
				"a lone debit also fails the balance check",
			).toBe(true);
		});
	},
);

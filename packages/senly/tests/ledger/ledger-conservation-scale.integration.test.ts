import { setDefaultTimeout } from "bun:test";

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
import { KES_MPESA } from "@/test-support/ledger-network";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"ledger conservation past 100 legs (real PostgreSQL)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			for (let index = 0; index < 60; index += 1) {
				await postLedgerGroup(
					kit.adapter,
					paymentCapturedPosting({
						...KES_MPESA,
						amount: 1000,
						tax: 160,
						sourceId: `pi_${index}`,
					}),
				);
			}
		}, 60_000);

		const insertGroup = (
			groupId: string,
			legs: Array<[account: string, direction: string, amount: number]>,
		) =>
			kit.pool.query(
				`insert into ledger_entries
				   (id, entry_group_id, account, direction, amount, currency, source_type, source_id, provider)
				 select gen_random_uuid(), $1, (leg->>0)::ledger_account, (leg->>1)::ledger_direction, (leg->>2)::int, 'KES', 'manual', 'tamper',
						case when leg->>0 like 'PROVIDER%' then 'DARAJA' end
				   from jsonb_array_elements($2::jsonb) as leg`,
				[groupId, JSON.stringify(legs)],
			);

		test("a balanced ledger of 180 legs reconciles clean", async () => {
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});

		test("catches an unbalanced group posted after 100 legs", async () => {
			const badGroup = "00000000-0000-4000-8000-000000000003";
			await insertGroup(badGroup, [
				["REVENUE", "DEBIT", 5000],
				["PROVIDER_CLEARING", "CREDIT", 1],
			]);

			const violations = await checkLedgerConservation(kit.adapter);
			expect(
				violations.map((violation) => [
					violation.invariant,
					violation.detail,
					violation.evidence.entryGroupId,
				]),
			).toEqual([
				[
					"I1_CONSERVATION",
					"ledger entry group does not balance (debits !== credits)",
					badGroup,
				],
			]);
		});

		test("catches a lone leg posted after 100 legs", async () => {
			const loneGroup = "00000000-0000-4000-8000-000000000005";
			await insertGroup(loneGroup, [["REVENUE", "DEBIT", 700]]);

			const details = (await checkLedgerConservation(kit.adapter)).map(
				(violation) => [violation.detail, violation.evidence.entryGroupId],
			);
			expect(details).toContainEqual([
				"ledger entry group has fewer than two legs",
				loneGroup,
			]);
		});

		test("catches tax liability breaches across the whole ledger", async () => {
			await insertGroup("00000000-0000-4000-8000-000000000004", [
				["VAT_PAYABLE", "DEBIT", 60 * 160 + 1],
				["PROVIDER_CLEARING", "CREDIT", 60 * 160 + 1],
			]);

			const details = (await checkLedgerConservation(kit.adapter))
				.filter((violation) => violation.invariant === "I10_TAX_LIABILITY")
				.map((violation) => violation.detail);
			expect(details).toEqual([
				"VAT_PAYABLE debited by a source that may not reduce tax liability (only a refund, a customer balance transaction or a tax remittance may)",
				"VAT_PAYABLE balance is negative (more tax un-booked than was collected)",
			]);
		});
	},
);

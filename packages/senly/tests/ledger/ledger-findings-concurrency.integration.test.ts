import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runWithTransaction } from "@/core/context";
import type { LedgerFindingInput } from "@/core/types/context";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason as mysqlUnavailableReason } from "@/test-support/mysql-harness";
import { integrationUnavailableReason as pgUnavailableReason } from "@/test-support/pg-harness";

const finding = (key: string): LedgerFindingInput => ({
	finding_key: key,
	invariant: "I8_CLEARING_NON_NEGATIVE",
	severity: "CRITICAL",
	detail: "more money left M-PESA clearing than was captured into it",
	evidence: { clearingBalance: -1_000 },
});

describe
	.skipIf((pgUnavailableReason() ?? mysqlUnavailableReason()) !== null)
	.each(MIGRATED_ENGINES)("concurrent ledger finding runs on %s", (engine) => {
	let db: MigratedDatabase;

	beforeAll(async () => {
		db = await startMigratedDatabase(engine, schemaWithout([]));
	}, 300_000);

	afterAll(async () => {
		await db?.teardown();
	}, 60_000);

	const run = (findings: LedgerFindingInput[]) =>
		runWithTransaction(db.adapter, () =>
			db.internal.recordLedgerFindings(findings, {
				at: new Date(),
				unchecked: [],
			}),
		);

	it("two runs at once leave one row per finding and report it detected once", async () => {
		for (let round = 0; round < 5; round += 1) {
			const findings = [finding(`race-${round}-a`), finding(`race-${round}-b`)];

			const [first, second] = await Promise.all([run(findings), run(findings)]);

			for (const { finding_key } of findings) {
				expect(
					await db.select("ledger_findings", { finding_key }),
				).toHaveLength(1);
			}
			expect(first.detected.length + second.detected.length).toBe(
				findings.length,
			);
		}
	}, 120_000);
});

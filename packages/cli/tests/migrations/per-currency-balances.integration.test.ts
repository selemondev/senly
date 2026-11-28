import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import { runPendingSteps } from "../../src/migrations/run-steps";
import { perCurrencyBalances } from "../../src/migrations/steps/2026-11-25-01-per-currency-balances";

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"2026-11-25-03-per-currency-balances after_diff step on %s",
	(engine) => {
		let db: MigratedDatabase;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout([]));
			const q = (name: string) =>
				db.dialect === "postgres" ? `"${name}"` : `\`${name}\``;
			await db.query(
				`alter table ${q("customers")} add column ${q("balance")} bigint not null default 0`,
			);
			await db.query(
				`alter table ${q("agent_authorization_policies")} add column ${q("max_amount")} bigint not null default 0`,
			);
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("inserts one KES row per customer equal to old customers.balance and one KES row per policy", async () => {
			const customerZero = randomUUID();
			const customerFunded = randomUUID();
			const identityId = randomUUID();
			const policyId = randomUUID();
			const now = new Date();

			await db.insert("customers", {
				id: customerZero,
				email: `zero-${customerZero}@example.com`,
				first_name: "Zero",
				balance: 0,
				created_at: now,
				updated_at: now,
			});
			await db.insert("customers", {
				id: customerFunded,
				email: `funded-${customerFunded}@example.com`,
				first_name: "Funded",
				balance: 150_000,
				created_at: now,
				updated_at: now,
			});
			await db.insert("agent_identities", {
				id: identityId,
				name: "Migration agent",
				status: "ACTIVE",
				metadata: JSON.stringify({}),
				created_at: now,
				updated_at: now,
			});
			await db.insert("agent_authorization_policies", {
				id: policyId,
				agent_identity_id: identityId,
				name: "Migration policy",
				active: true,
				max_amount: 250_000,
				allowed_providers: JSON.stringify(["DARAJA"]),
				required_approvals: 1,
				approval_window_minutes: 1440,
				metadata: JSON.stringify({}),
				created_at: now,
				updated_at: now,
			});

			const runStep = () =>
				runPendingSteps(
					{
						query: db.query,
						dialect: db.dialect,
						steps: [perCurrencyBalances],
						schemaTables: new Set(perCurrencyBalances.tables),
						rerun: "npx @senly/cli migrate",
					},
					"after_diff",
				);

			expect(await perCurrencyBalances.isApplied(db.query, db.dialect)).toBe(
				false,
			);
			const statements = perCurrencyBalances.statements(db.dialect, null);
			await db.query(statements[0]!.sql);
			expect(await perCurrencyBalances.isApplied(db.query, db.dialect)).toBe(
				false,
			);
			const applied = await runStep();
			expect(applied).toEqual([perCurrencyBalances.id]);
			expect(await perCurrencyBalances.isApplied(db.query, db.dialect)).toBe(
				true,
			);

			const zeroRows = await db.select("customer_balances", {
				customer_id: customerZero,
			});
			expect(zeroRows).toHaveLength(1);
			expect(zeroRows[0]!.currency).toBe("KES");
			expect(Number(zeroRows[0]!.balance)).toBe(0);

			const fundedRows = await db.select("customer_balances", {
				customer_id: customerFunded,
			});
			expect(fundedRows).toHaveLength(1);
			expect(fundedRows[0]!.currency).toBe("KES");
			expect(Number(fundedRows[0]!.balance)).toBe(150_000);

			const policyLimits = await db.select(
				"agent_authorization_policy_limits",
				{ policy_id: policyId },
			);
			expect(policyLimits).toHaveLength(1);
			expect(policyLimits[0]!.currency).toBe("KES");
			expect(Number(policyLimits[0]!.max_amount)).toBe(250_000);

			expect(await runStep()).toEqual([]);
		});
	},
);

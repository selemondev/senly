import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

const NEW_TABLES = ["provider_network_accounts"];

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"provider_network_accounts on %s",
	(engine) => {
		let db: MigratedDatabase;
		let upgradedTables: Set<string>;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout(NEW_TABLES));
			const upgrade = await db.plan();
			upgradedTables = new Set(
				upgrade.statements.flatMap((entry) =>
					entry.kind !== "registry" ? [entry.table] : [],
				),
			);
			await db.apply(upgrade);
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("adds only provider_network_accounts and a second migrate run plans nothing", async () => {
			expect(upgradedTables).toEqual(new Set(NEW_TABLES));
			const second = await db.plan();
			expect(second.refusals).toEqual([]);
			expect(second.statements.map((entry) => entry.sql)).toEqual([]);
		});

		it("converges concurrent pinProviderNetworkAccount inserts to one stored row", async () => {
			const results = await Promise.all(
				["600101", "600102", "600103", "600104", "600105"].map((account) =>
					db.internal.pinProviderNetworkAccount({
						provider: "DARAJA",
						network: "mpesa",
						account,
					}),
				),
			);

			const winner = results[0]?.account;
			expect(winner).toBeDefined();
			expect(results.every((row) => row.account === winner)).toBe(true);
			expect(await db.internal.listProviderNetworkAccounts()).toEqual([
				expect.objectContaining({
					provider: "DARAJA",
					network: "mpesa",
					account: winner,
				}),
			]);
		});
	},
);

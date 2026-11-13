import { generateSQL, generateTriggers } from "@senly/schema/engine";
import { LedgerAccount, LedgerDirection } from "@senly/shared";
import { Kysely, PostgresDialect } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { kyselyAdapter } from "@/core/db/adapters/kysely-adapter/kysely-adapter";
import type { MySqlPool } from "@/core/db/runtime";
import { createMySqlRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import type { MySQLHarness } from "@/test-support/mysql-harness";
import { createMySQLHarness } from "@/test-support/mysql-harness";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const options = { version: "2026-08-27" } as unknown as SenlyOptions;

describe.skipIf(integrationUnavailableReason() !== null)(
	"reconciliation reads only accounts that end in _CLEARING",
	() => {
		let pg: TestDatabase;
		let mysql: MySQLHarness;
		let mysqlAdapter: DBAdapter<SenlyOptions>;
		let kysely: DBAdapter<SenlyOptions>;

		beforeAll(async () => {
			[pg, mysql] = await Promise.all([
				createTestDatabase(),
				createMySQLHarness(),
			]);
			await mysql.apply(
				generateSQL({ dialect: "mysql", schema: senlySchema }).sql,
			);
			await mysql.apply(
				generateTriggers({ dialect: "mysql", schema: senlySchema }).sql,
			);
			mysqlAdapter = drizzleAdapter(
				await createMySqlRuntime(mysql.pool as unknown as MySqlPool, {
					portableSchema: senlySchema,
				}),
			)(options) as DBAdapter<SenlyOptions>;
			kysely = kyselyAdapter(
				new Kysely({ dialect: new PostgresDialect({ pool: pg.pool }) }),
			)(options);
		}, 240_000);

		afterAll(async () => {
			await Promise.allSettled([pg?.teardown(), mysql?.teardown()]);
		}, 60_000);

		const backends: Array<[string, () => DBAdapter<SenlyOptions>]> = [
			["drizzle postgres", () => pg.adapter],
			["kysely postgres", () => kysely],
			["drizzle mysql", () => mysqlAdapter],
		];

		const creditWithoutCapture = (account: string, sourceId: string) =>
			postLedgerGroup(adapterUnderTest, {
				sourceType: "payment_intent",
				sourceId,
				legs: [
					{
						account: LedgerAccount.REVENUE,
						direction: LedgerDirection.DEBIT,
						amount: 1_000,
					},
					{ account, direction: LedgerDirection.CREDIT, amount: 1_000 },
				],
			});
		let adapterUnderTest: DBAdapter<SenlyOptions>;

		it.each(backends)(
			"%s: a lookalike account without the underscore is not a clearing account",
			async (name, get) => {
				adapterUnderTest = get();
				await creditWithoutCapture("FAKEPAYXCLEARING", `lookalike-${name}`);

				expect(await checkLedgerConservation(adapterUnderTest)).toEqual([]);
			},
		);

		it.each(backends)(
			"%s: a real clearing account that only has credits is flagged",
			async (name, get) => {
				adapterUnderTest = get();
				await creditWithoutCapture("FAKEPAY_CLEARING", `real-${name}`);

				expect(await checkLedgerConservation(adapterUnderTest)).toEqual([
					expect.objectContaining({
						invariant: "I8_CLEARING_NON_NEGATIVE",
						evidence: expect.objectContaining({ account: "FAKEPAY_CLEARING" }),
					}),
				]);
			},
		);
	},
);

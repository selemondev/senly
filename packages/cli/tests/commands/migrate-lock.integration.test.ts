import { diffSchema, introspect } from "@senly/schema/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { MySQLHarness } from "@/test-support/mysql-harness";
import {
	createMySQLHarness,
	integrationUnavailableReason,
} from "@/test-support/mysql-harness";
import type { TestDatabase } from "@/test-support/pg-harness";
import { createTestDatabase } from "@/test-support/pg-harness";

import { openDatabase } from "../../src/commands/database";
import type { Database, SqlDialect } from "../../src/commands/database";
import { applyPlan } from "../../src/commands/migrate";
import { withMigrationLock } from "../../src/commands/migration-lock";
import { CliError } from "../../src/core/errors";
import { schema } from "../fixtures/migrate-app/schema";

const migrateOnce = async (
	database: Database,
	holdUntil: Promise<void> | null,
	onLocked: () => void,
): Promise<number> =>
	database.withConnection((query) =>
		withMigrationLock(database.dialect, query, "migrate", async () => {
			onLocked();
			if (holdUntil !== null) await holdUntil;
			const live = await introspect({ dialect: database.dialect, query });
			const plan = diffSchema({
				schema,
				live,
				dialect: database.dialect,
				acceptDataLoss: false,
			});
			await applyPlan(
				database.dialect,
				query,
				plan.session,
				plan.statements,
				"migrate",
			);
			return plan.statements.length;
		}),
	);

const tableCount = async (database: Database): Promise<number> => {
	const sql =
		database.dialect === "postgres"
			? "select count(*) as n from information_schema.tables where table_schema = 'public' and table_name = 'customers'"
			: "select count(*) as n from information_schema.tables where table_schema = database() and table_name = 'customers'";
	const result = await database.query(sql);
	return Number(result.rows[0]?.n);
};

const overlap = async (database: Database): Promise<void> => {
	const gate = Promise.withResolvers<void>();
	const locked = Promise.withResolvers<void>();
	const first = migrateOnce(database, gate.promise, () => locked.resolve());
	await locked.promise;

	let second: CliError | undefined;
	try {
		await migrateOnce(database, null, () => undefined);
	} catch (error) {
		if (!(error instanceof CliError)) throw error;
		second = error;
	}
	expect(second).toBeInstanceOf(CliError);
	expect(second?.reason).toBe("migration_running");
	expect(await tableCount(database)).toBe(0);

	gate.resolve();
	expect(await first).toBeGreaterThan(0);
	expect(await tableCount(database)).toBe(1);

	const again = await migrateOnce(database, null, () => undefined);
	expect(again).toBe(0);
};

describe.skipIf(integrationUnavailableReason() !== null)(
	"migrate lock (real databases)",
	() => {
		let postgres: TestDatabase;
		let mysql: MySQLHarness;
		const open = (dialect: SqlDialect): Promise<Database> =>
			openDatabase(dialect === "postgres" ? postgres.pool : mysql.pool);

		beforeAll(async () => {
			postgres = await createTestDatabase();
			await postgres.pool.query("drop schema public cascade");
			await postgres.pool.query("create schema public");
			mysql = await createMySQLHarness();
		}, 360_000);

		afterAll(async () => {
			await postgres?.teardown();
			await mysql?.teardown();
		}, 60_000);

		it("lets one of two overlapping runs apply on PostgreSQL and stops the other", async () => {
			await overlap(await open("postgres"));
		}, 120_000);

		it("lets one of two overlapping runs apply on MySQL and stops the other", async () => {
			await overlap(await open("mysql"));
		}, 120_000);
	},
);

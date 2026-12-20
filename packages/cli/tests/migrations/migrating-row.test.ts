import { setDefaultTimeout } from "bun:test";

import { PGlite } from "@electric-sql/pglite";
import type { QueryFn } from "@senly/schema/engine";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { applyPlan } from "../../src/commands/migrate";
import {
	readMigrationState,
	withMigratingRow,
} from "../../src/migrations/state";

const TARGET = "2099-01-01-01-later-step";
const RERUN = "npx @senly/cli migrate";

let db: PGlite;
let query: QueryFn;

beforeEach(() => {
	db = new PGlite();
	query = (sql, params) => db.query(sql, params);
});

afterEach(async () => {
	await db.close();
});

const failingRun = (changed: boolean) =>
	withMigratingRow(
		"postgres",
		query,
		{ target: TARGET, changed: () => changed },
		RERUN,
		async () => {
			throw new Error("the run stopped");
		},
	);

describe("withMigratingRow", () => {
	setDefaultTimeout(60_000);
	it("leaves the row set with its time and target when the run changed the database and then failed", async () => {
		const before = Date.now();
		await expect(failingRun(true)).rejects.toThrow("the run stopped");

		const { migrating } = await readMigrationState(query, "postgres");
		expect(migrating?.target).toBe(TARGET);
		expect(migrating?.since).toMatch(
			/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
		);
		expect(Date.parse(migrating?.since ?? "")).toBeGreaterThanOrEqual(
			before - 1_000,
		);
	});

	it("keeps the first run's time when a later run sets the row again", async () => {
		await expect(failingRun(true)).rejects.toThrow("the run stopped");
		const first = (await readMigrationState(query, "postgres")).migrating;
		await expect(failingRun(true)).rejects.toThrow("the run stopped");

		expect((await readMigrationState(query, "postgres")).migrating).toEqual(
			first,
		);
	});

	it("clears the row when the run refuses before any change", async () => {
		await expect(failingRun(false)).rejects.toThrow("the run stopped");

		expect((await readMigrationState(query, "postgres")).migrating).toBe(null);
	});

	it("keeps the row a failed run left when a later run refuses before any change", async () => {
		await expect(failingRun(true)).rejects.toThrow("the run stopped");
		const left = (await readMigrationState(query, "postgres")).migrating;
		await expect(failingRun(false)).rejects.toThrow("the run stopped");

		expect((await readMigrationState(query, "postgres")).migrating).toEqual(
			left,
		);
	});

	it("clears the row after the run finishes", async () => {
		const seen = await withMigratingRow(
			"postgres",
			query,
			{ target: TARGET, changed: () => true },
			RERUN,
			async () => (await readMigrationState(query, "postgres")).migrating,
		);

		expect(seen?.target).toBe(TARGET);
		expect((await readMigrationState(query, "postgres")).migrating).toBe(null);
	});
});

describe("withMigratingRow around applyPlan", () => {
	setDefaultTimeout(60_000);
	const statements = [
		{
			sql: "create table widgets (id int, constraint widgets_id_unique unique (id) deferrable initially deferred)",
			table: "widgets",
			kind: "create" as const,
		},
		{
			sql: "insert into widgets values (1), (1)",
			table: "widgets",
			kind: "create" as const,
		},
	];

	const migrate = (through: QueryFn) => {
		let changed = false;
		return withMigratingRow(
			"postgres",
			query,
			{ target: TARGET, changed: () => changed },
			RERUN,
			() =>
				applyPlan("postgres", through, [], statements, RERUN, () => {
					changed = true;
				}),
		);
	};

	const widgetsExists = async () =>
		(await query("select to_regclass('widgets') as name")).rows[0]?.name !==
		null;

	it("clears the row when the final commit fails and rolls back", async () => {
		await expect(migrate(query)).rejects.toThrow("Failed to update");

		expect(await widgetsExists()).toBe(false);
		expect((await readMigrationState(query, "postgres")).migrating).toBe(null);
	});

	it("keeps the row when the commit may have landed and the rollback fails", async () => {
		const dropsAfterCommit: QueryFn = async (sql, params) => {
			if (sql === "insert into widgets values (1), (1)")
				return query("insert into widgets values (1)");
			if (sql === "commit") {
				await query(sql);
				throw new Error("connection lost");
			}
			if (sql === "rollback") throw new Error("connection lost");
			return query(sql, params);
		};

		await expect(migrate(dropsAfterCommit)).rejects.toThrow("Failed to update");

		expect(await widgetsExists()).toBe(true);
		expect(
			(await readMigrationState(query, "postgres")).migrating?.target,
		).toBe(TARGET);
	});
});

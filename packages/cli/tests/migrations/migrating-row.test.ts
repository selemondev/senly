import { PGlite } from "@electric-sql/pglite";
import type { QueryFn } from "@senly/schema/engine";
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	setDefaultTimeout,
} from "vitest";

import {
	readMigrationState,
	withMigratingRow,
} from "../../src/migrations/state";

const TARGET = "2026-11-20-01-payment-attempts-backfill";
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

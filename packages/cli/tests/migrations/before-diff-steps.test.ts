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
	recordCreatedSteps,
	runPendingSteps,
	stepsWithoutTables,
} from "../../src/migrations/run-steps";
import { readMigrationState } from "../../src/migrations/state";
import type { MigrationStep } from "../../src/migrations/step";

const STEP_ID = "2099-01-01-01-lowercase-widget-names";
const SCHEMA_CHANGE =
	"create unique index if not exists widgets_name_lower on widgets (name) where name = lower(name)";

const lowercaseNames: MigrationStep = {
	id: STEP_ID,
	position: "before_diff",
	tables: ["widgets"],
	statements: () => [{ sql: "update widgets set name = lower(name)" }],
	isApplied: async (query) =>
		Number(
			(
				await query(
					"select count(*) as total from widgets where name <> lower(name)",
				)
			).rows[0]?.total,
		) === 0,
};

let db: PGlite;
let log: string[];
let query: QueryFn;

beforeEach(() => {
	db = new PGlite();
	log = [];
	query = (sql, params) => {
		log.push(sql);
		return db.query(sql, params);
	};
});

afterEach(async () => {
	await db.close();
});

const migrate = async (): Promise<string[]> => {
	const run = {
		query,
		dialect: "postgres" as const,
		steps: [lowercaseNames],
		schemaTables: new Set(["widgets"]),
		settings: { mpesaAccount: null },
		rerun: "senly migrate",
	};
	const created = await stepsWithoutTables(run, "before_diff");
	const ran = await runPendingSteps(run, "before_diff");
	await query("create table if not exists widgets (id int, name text)");
	await query(SCHEMA_CHANGE);
	ran.push(...(await recordCreatedSteps(run, created)));
	ran.push(...(await runPendingSteps(run, "after_diff")));
	return ran;
};

describe("migration steps that run before the schema change", () => {
	setDefaultTimeout(60_000);

	it("records the step on an empty database in one run", async () => {
		expect(await migrate()).toEqual([STEP_ID]);

		expect(await readMigrationState(query, "postgres")).toMatchObject({
			recorded: [STEP_ID],
			version: STEP_ID,
			migrating: null,
		});
		expect(log).not.toContain("update widgets set name = lower(name)");
	});

	it("runs the step before the schema change on a database with the tables", async () => {
		await db.exec(
			"create table widgets (id int, name text); insert into widgets values (1, 'Bolt')",
		);

		expect(await migrate()).toEqual([STEP_ID]);

		const update = log.indexOf("update widgets set name = lower(name)");
		expect(update).toBeGreaterThan(-1);
		expect(update).toBeLessThan(log.indexOf(SCHEMA_CHANGE));
		expect((await db.query("select name from widgets")).rows).toEqual([
			{ name: "bolt" },
		]);
		expect((await readMigrationState(query, "postgres")).version).toBe(STEP_ID);
	});
});

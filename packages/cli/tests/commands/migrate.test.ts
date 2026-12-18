import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import {
	diffSchema,
	introspect,
	type PlannedStatement,
	type QueryFn,
} from "@senly/schema/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderMigrationSQL } from "../../src/commands/generate";
import { applyPlan } from "../../src/commands/migrate";
import { CliError } from "../../src/core/errors";
import { schema } from "../fixtures/migrate-app/schema";
import { useNpxRunner } from "../npx-runner";
import { type CliRun, fakePrompts, runMain } from "../support/cli";
import {
	useMigrationSteps,
	useShippedMigrationSteps,
} from "../support/migration-steps";
import { pgliteDataDirs } from "../support/pglite-data";
import type { JsonValue } from "./dev-app";

useNpxRunner();
const freshDataDir = pgliteDataDirs();

const BILLING = fileURLToPath(
	new URL("../fixtures/migrate-app/billing.ts", import.meta.url),
);

let cwd: string;
let data: string;
let last: CliRun;

beforeEach(async () => {
	cwd = await mkdtemp(join(tmpdir(), "senly-migrate-"));
	data = await freshDataDir();
	vi.stubEnv("SENLY_FIXTURE_DATA_DIR", data);
	vi.stubEnv("SENLY_FIXTURE_BETTER_AUTH", "");
	useMigrationSteps([]);
});

afterEach(async () => {
	vi.unstubAllEnvs();
	useShippedMigrationSteps();
	delete process.env.DATABASE_URL;
	await rm(cwd, { recursive: true, force: true });
	await rm(data, { recursive: true, force: true });
});

const run = async (
	args: string[],
	options?: Parameters<typeof runMain>[1],
): Promise<number> => {
	last = await runMain([...args, "--cwd", cwd, "--config", BILLING], options);
	return last.code;
};

interface ErrorDocument {
	status: string;
	reason: string;
	message: string;
	next: { command: string; argv: string[]; when: string }[];
	data: Record<string, JsonValue>;
}

interface MigrationDocument {
	upToDate?: boolean;
	applied?: number;
	statements: PlannedStatement[];
	effectsDigest?: string;
	damage?: JsonValue[];
	path?: string | null;
	steps?: JsonValue[];
}

interface StdoutDocument {
	outcome: string;
	migration: MigrationDocument;
	warnings?: JsonValue[];
	next?: JsonValue[];
}

const stdoutJson = (): StdoutDocument => JSON.parse(last.stdout);
const migration = (): MigrationDocument => stdoutJson().migration;
const failure = (): ErrorDocument => {
	const lines = last.stderr.trim().split("\n");
	return JSON.parse(lines.at(-1) ?? "");
};

const withDb = async <T>(fn: (db: PGlite) => Promise<T>): Promise<T> => {
	const db = new PGlite(data);
	try {
		return await fn(db);
	} finally {
		await db.close();
	}
};

const tables = (): Promise<string[]> =>
	withDb(async (db) =>
		(
			await db.query<{ table_name: string }>(
				"select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name",
			)
		).rows.map((row) => row.table_name),
	);

describe("migrate", () => {
	it("offers a scoped digest-bound next step for an interactive preview", async () => {
		expect(await run(["migrate", "--dry-run"], { terminal: true })).toBe(0);
		expect(last.stderr).toMatch(/customers\s+Create/);
		expect(last.stderr).toContain("--effects-digest");
		expect(last.stderr).toContain("--config");
		expect(last.stderr).not.toContain("--yes");
		expect(await tables()).toEqual([]);
	}, 60000);
	it("creates the tables with --yes, then reports up to date", async () => {
		expect(await run(["migrate", "--yes", "--json"])).toBe(0);
		expect(stdoutJson().outcome).toBe("applied");
		expect(migration().upToDate).toBe(false);
		expect(migration().applied).toBeGreaterThan(0);
		expect(await tables()).toEqual(
			expect.arrayContaining(["customers", "ledger_entries"]),
		);

		expect(await run(["migrate", "--yes"])).toBe(0);
		expect(last.stdout).toBe("");
		expect(last.stderr).toContain("Database is up to date");
		expect(await run(["migrate", "--json"])).toBe(0);
		expect(stdoutJson().outcome).toBe("unchanged");
		expect(migration()).toMatchObject({ upToDate: true, applied: 0 });
	}, 60_000);

	it("keeps stdout empty and writes the receipt and plan to stderr", async () => {
		expect(await run(["migrate", "--yes"])).toBe(0);
		expect(last.stdout).toBe("");
		expect(last.stderr).toMatch(/Applied\s+\d+ changes?/);
		expect(last.stderr).not.toMatch(/successfully|please|!\s*$/im);
	}, 60_000);

	it("prints one line per table and changes nothing with --dry-run", async () => {
		expect(await run(["migrate", "--dry-run"])).toBe(0);
		expect(last.stdout).toBe("");
		const text = last.stderr;
		expect(text).toMatch(/changes across 2 tables/);
		expect(text).toMatch(/customers: \d+ changes?/);
		expect(text).not.toContain('create table "customers"');
		expect(text).toContain("Record Senly's tables in senly_tables");
		expect(text).toContain("Dry run. Nothing was changed.");
		expect(await tables()).toEqual([]);
		expect(await readdir(cwd)).toEqual([]);
		expect(await run(["migrate", "--dry-run", "--verbose"])).toBe(0);
		expect(last.stderr).toContain('create table "customers"');
		expect(await run(["migrate", "--dry-run", "--json"])).toBe(0);
		expect(stdoutJson().outcome).toBe("planned");
		expect(
			migration().statements.some((statement: { sql: string }) =>
				statement.sql.includes('create table "customers"'),
			),
		).toBe(true);
	}, 60_000);

	it("records Senly's tables as one change in a database migrated before the record existed", async () => {
		expect(await run(["migrate", "--yes"])).toBe(0);
		await withDb((db) => db.exec(`drop table "senly_tables";`));

		expect(await run(["migrate", "--dry-run"])).toBe(0);
		const text = last.stderr;
		expect(text).toMatch(/\b1 change\b(?! across)/);
		expect(text).toContain("Record Senly's tables in senly_tables");
		expect(text).not.toContain('create table "customers"');

		expect(await run(["migrate", "--yes", "--json"])).toBe(0);
		expect(migration()).toMatchObject({ upToDate: false, applied: 1 });
		const owners = await withDb(
			async (db) =>
				(
					await db.query<{ table_name: string; owner: string }>(
						`select table_name, owner from "senly_tables" order by table_name`,
					)
				).rows,
		);
		expect(owners).toEqual([
			{ table_name: "customers", owner: "app" },
			{ table_name: "ledger_entries", owner: "app" },
		]);
		expect(await run(["migrate", "--json"])).toBe(0);
		expect(migration().upToDate).toBe(true);
	}, 60_000);

	it("runs a migration that only adds things without a question or --yes", async () => {
		const { prompts, asked } = fakePrompts([]);
		expect(await run(["migrate"], { terminal: true, prompts })).toBe(0);
		expect(asked).toEqual([]);
		expect(await tables()).toContain("customers");

		await withDb((db) => db.exec(`drop table "ledger_entries";`));
		expect(await run(["migrate", "--json"])).toBe(0);
		expect(stdoutJson().outcome).toBe("applied");
		expect(await run(["migrate"], { env: { CI: "1" } })).toBe(0);
		expect(await run(["migrate", "--non-interactive"])).toBe(0);
	}, 60_000);

	it("names the billing file and the database without its password before the plan", async () => {
		vi.stubEnv(
			"SENLY_FIXTURE_DATABASE_URL",
			"postgres://app:s3cret@localhost:5432/app",
		);
		vi.stubEnv("DATABASE_URL", undefined);
		await writeFile(
			join(cwd, ".env.local"),
			"DATABASE_URL=postgres://app:s3cret@localhost:5432/app\n",
		);

		expect(await run(["migrate", "--dry-run"])).toBe(0);
		delete process.env.DATABASE_URL;
		const text = last.stderr;
		expect(text).toMatch(/Billing file\s+\S*billing\.ts/);
		expect(text).toMatch(/Database\s+postgres:\/\/app@localhost:5432\/app/);
		expect(text).toMatch(/Source\s+DATABASE_URL in \.env\.local/);
		expect(text).not.toContain("s3cret");
		expect(text).not.toContain("isn't a local database");
		expect(text.indexOf("Database ")).toBeLessThan(
			text.indexOf("changes across"),
		);

		vi.stubEnv("DATABASE_URL", "postgres://app:s3cret@localhost:5432/app");
		expect(await run(["migrate", "--dry-run"])).toBe(0);
		expect(last.stderr).toMatch(/Source\s+DATABASE_URL in the environment/);
	}, 60_000);

	it("warns once before the plan when the database isn't local", async () => {
		vi.stubEnv(
			"SENLY_FIXTURE_DATABASE_URL",
			"postgres://app:s3cret@db.example.com:5432/app",
		);
		expect(await run(["migrate", "--dry-run"])).toBe(0);
		const text = last.stderr;
		expect(text.match(/db\.example\.com isn't a local database/g)).toHaveLength(
			1,
		);
		expect(text).toContain("migrate changes it.");
		expect(text.indexOf("isn't a local database")).toBeLessThan(
			text.indexOf("changes across"),
		);
		expect(text).not.toContain("s3cret");

		expect(await run(["migrate", "--dry-run", "--json"])).toBe(0);
		expect(stdoutJson().warnings).toEqual([
			expect.objectContaining({ reason: "database_not_local" }),
		]);
		expect(last.stderr.match(/isn't a local database/g)).toHaveLength(1);
	}, 60_000);

	it("keeps exit 0 and an empty stdout when closing the database fails after an additive migration", async () => {
		vi.stubEnv("SENLY_FIXTURE_CLOSE_FAILS", "1");
		expect(await run(["migrate"])).toBe(0);
		expect(last.stdout).toBe("");
	}, 60_000);

	it("rejects an unknown option with exit 2", async () => {
		expect(await run(["migrate", "--yess"])).toBe(2);
		expect(last.stdout).toBe("");
		expect(last.stderr).toContain("Unknown option");
		expect(last.stderr.match(/--yes\b/g)?.length ?? 0).toBeLessThanOrEqual(2);
		expect(await run(["migrate", "--accept-data-loss"])).toBe(2);
		expect(last.stderr).toContain("Unknown option");
	}, 60_000);

	describe("data loss", () => {
		const addNickname = async (): Promise<void> => {
			expect(await run(["migrate"])).toBe(0);
			await withDb((db) =>
				db.exec(
					`insert into "customers" ("id", "email") values ('00000000-0000-4000-8000-000000000001', 'a@example.com'); alter table "customers" add column "nickname" text;`,
				),
			);
		};

		const customerColumns = (): Promise<string[]> =>
			withDb(async (db) =>
				(
					await db.query<{ column_name: string }>(
						"select column_name from information_schema.columns where table_name = 'customers'",
					)
				).rows.map((row) => row.column_name),
			);

		it("lists each column with its row count and needs --database and --yes without a terminal", async () => {
			await addNickname();

			expect(await run(["migrate", "--json"])).toBe(2);
			expect(last.stdout).toBe("");
			const document = failure();
			expect(document).toMatchObject({
				status: "action_required",
				reason: "confirmation_required",
			});
			expect(document.data.database).toBe("postgres");
			expect(document.data.effects).toEqual([
				expect.objectContaining({
					table: "customers",
					column: "nickname",
					rows: 1,
				}),
			]);
			const digest = String(document.data.digest);
			expect(digest).toMatch(/^[0-9a-f]{16}$/);
			expect(document.next[0]?.command).toMatch(
				new RegExp(
					`^npx @senly/cli migrate .*--database postgres --yes --effects-digest ${digest}$`,
				),
			);
			expect(await customerColumns()).toContain("nickname");

			for (const flags of [
				["--yes"],
				["--database", "postgres"],
				["--non-interactive"],
			]) {
				expect(await run(["migrate", ...flags])).toBe(2);
				expect(last.stdout).toBe("");
				expect(last.stderr).toContain("customers.nickname");
				expect(last.stderr).toMatch(/1 row in the table/);
				expect(last.stderr).toContain("--database postgres");
			}
			expect(await run(["migrate"], { env: { CI: "1" } })).toBe(2);
			expect(await customerColumns()).toContain("nickname");
		}, 60_000);

		it("applies with --database and --yes", async () => {
			await addNickname();
			expect(await run(["migrate", "--database", "postgres", "--yes"])).toBe(0);
			expect(await customerColumns()).not.toContain("nickname");
			expect(await run(["migrate", "--json"])).toBe(0);
			expect(migration().upToDate).toBe(true);
		}, 60_000);

		it("rejects a --database that names another database", async () => {
			await addNickname();
			expect(
				await run(["migrate", "--database", "production", "--yes", "--json"]),
			).toBe(2);
			const document = failure();
			expect(document.reason).toBe("invalid_arguments");
			expect(document.data).toEqual({
				option: "--database",
				expected: "postgres",
			});
			expect(await customerColumns()).toContain("nickname");
		}, 60_000);

		it("fails with effects_changed when the plan moved since it was shown", async () => {
			await addNickname();
			expect(await run(["migrate", "--dry-run", "--json"])).toBe(0);
			const shown = String(migration().effectsDigest);

			expect(
				await run([
					"migrate",
					"--database",
					"postgres",
					"--yes",
					"--effects-digest",
					"0000000000000000",
					"--json",
				]),
			).toBe(1);
			const document = failure();
			expect(document.reason).toBe("effects_changed");
			expect(document.data.expected).toBe("0000000000000000");
			expect(document.data.digest).toBe(shown);
			expect(await customerColumns()).toContain("nickname");

			expect(
				await run([
					"migrate",
					"--database",
					"postgres",
					"--yes",
					"--effects-digest",
					shown,
				]),
			).toBe(0);
			expect(await customerColumns()).not.toContain("nickname");
		}, 60_000);

		it("asks for the database name on a terminal and applies when it is typed", async () => {
			await addNickname();
			const { prompts, asked } = fakePrompts(["postgres"]);
			expect(await run(["migrate"], { terminal: true, prompts })).toBe(0);
			expect(asked).toHaveLength(1);
			expect(asked[0]?.kind).toBe("text");
			expect(asked[0]?.message).toContain("database name");
			expect(last.stderr).toContain("customers.nickname");
			expect(last.stderr).toContain("This cannot be undone.");
			expect(await customerColumns()).not.toContain("nickname");
		}, 60_000);

		it("exits 130 and changes nothing when the typed name is wrong", async () => {
			await addNickname();
			const { prompts } = fakePrompts(["prod"]);
			expect(await run(["migrate"], { terminal: true, prompts })).toBe(130);
			expect(last.stdout).toBe("");
			expect(await customerColumns()).toContain("nickname");
		}, 60_000);

		it("plans it with --dry-run and asks nothing", async () => {
			await addNickname();
			expect(await run(["migrate", "--dry-run", "--json"])).toBe(0);
			expect(stdoutJson().outcome).toBe("planned");
			expect(migration().damage).toEqual([
				expect.objectContaining({
					table: "customers",
					column: "nickname",
					rows: 1,
				}),
			]);
			expect(await run(["migrate", "--dry-run"])).toBe(0);
			expect(last.stderr).toContain("customers.nickname");
			expect(last.stderr).toMatch(/Effects digest\s+[0-9a-f]{16}/);
			expect(await customerColumns()).toContain("nickname");
		}, 60_000);

		it("keeps exit 2 when closing the database fails afterwards", async () => {
			await addNickname();
			vi.stubEnv("SENLY_FIXTURE_CLOSE_FAILS", "1");
			expect(await run(["migrate", "--json"])).toBe(2);
			expect(failure().reason).toBe("confirmation_required");
		}, 60_000);

		it("writes it to a generated file with a warning and no question", async () => {
			await addNickname();
			expect(await run(["generate", "--json"])).toBe(0);
			expect(stdoutJson().warnings).toEqual([
				expect.objectContaining({ reason: "data_loss" }),
			]);
			const content = await readFile(
				join(cwd, String(migration().path)),
				"utf8",
			);
			expect(content).toMatch(/drop column "nickname"/i);
			expect(await customerColumns()).toContain("nickname");
		}, 60_000);
	});

	it("adds an enum label before the statements that use it", async () => {
		expect(await run(["migrate", "--yes"])).toBe(0);
		await withDb((db) =>
			db.exec(
				`alter table "customers" drop column "status"; drop type "customer_status"; create type "customer_status" as enum ('active');`,
			),
		);

		expect(await run(["migrate", "--yes", "--json"])).toBe(0);
		expect(JSON.stringify(migration().statements)).toMatch(/add value/i);
		const labels = await withDb(
			async (db) =>
				(
					await db.query<{ enumlabel: string }>(
						"select enumlabel from pg_enum join pg_type on pg_type.oid = enumtypid where typname = 'customer_status' order by enumsortorder",
					)
				).rows,
		);
		expect(labels.map((row) => row.enumlabel)).toEqual(["active", "archived"]);
		expect(await run(["migrate", "--json"])).toBe(0);
		expect(migration().upToDate).toBe(true);
	}, 60_000);

	it("blocks a change it can't make at all, with or without --dry-run", async () => {
		expect(await run(["migrate", "--yes"])).toBe(0);
		await withDb((db) =>
			db.exec(`alter table "customers" drop column "email";`),
		);

		for (const flags of [[], ["--dry-run"]]) {
			expect(await run(["migrate", "--yes", "--json", ...flags])).toBe(1);
			const document = failure();
			expect(document.reason).toBe("migration_blocked");
			expect(JSON.stringify(document.data.refusals)).toContain("email");
			expect(document.next).toHaveLength(1);
		}
	}, 60_000);

	it("blocks an index whose name another table holds, naming both", async () => {
		expect(await run(["migrate", "--yes"])).toBe(0);
		await withDb((db) =>
			db.exec(
				`drop index "ledger_entries_customer_idx"; create table "legacy_entries" ("customer_id" uuid); create index "ledger_entries_customer_idx" on "legacy_entries" ("customer_id");`,
			),
		);
		const reason = `The index "ledger_entries_customer_idx" cannot be created: "ledger_entries_customer_idx" already names an index on "legacy_entries", and PostgreSQL table and index names are unique per schema. Rename the index in the schema, or rename or drop the one in the database.`;

		for (const flags of [[], ["--dry-run"]]) {
			expect(await run(["migrate", "--yes", "--json", ...flags])).toBe(1);
			const document = failure();
			expect(document.reason).toBe("migration_blocked");
			expect(document.data.refusals).toEqual([
				{ table: "ledger_entries", column: null, reason },
			]);
		}
		expect(await run(["migrate", "--yes"])).toBe(1);
		expect(last.stdout).toBe("");
		expect(last.stderr).toContain(reason);
	}, 60_000);

	it("blocks a table that looks like a rename of one the schema no longer has", async () => {
		expect(await run(["migrate", "--yes"])).toBe(0);
		await withDb((db) =>
			db.exec(
				`alter table "customers" rename to "clients"; alter index "customers_pkey" rename to "clients_pkey"; alter index "customers_email_unique" rename to "clients_email_unique";`,
			),
		);
		const reason = `"clients" in the database has the same columns as "customers", which this migration would create empty, so this looks like a rename. Rename the table by hand with ALTER TABLE "clients" RENAME TO "customers"; or, if nothing uses "clients", drop it by hand.`;

		for (const flags of [[], ["--dry-run"]]) {
			expect(await run(["migrate", "--yes", "--json", ...flags])).toBe(1);
			const document = failure();
			expect(document.reason).toBe("migration_blocked");
			expect(document.data.refusals).toEqual([
				{ table: "customers", column: null, reason },
			]);
		}
		expect(await run(["migrate", "--yes"])).toBe(1);
		expect(last.stderr).toContain(reason);
		expect(await tables()).toEqual([
			"clients",
			"ledger_entries",
			"senly_migration_state",
			"senly_tables",
		]);
		expect(
			await withDb(
				async (db) =>
					(await db.query("select * from senly_migration_state")).rows,
			),
		).toEqual([]);
	}, 60_000);

	describe("--rename", () => {
		const renameByHand = async (): Promise<void> => {
			await withDb((db) =>
				db.exec(`alter table "customers" rename to "clients";`),
			);
		};

		it("applies the rename before the registry update and keeps the rows", async () => {
			expect(await run(["migrate", "--yes"])).toBe(0);
			await withDb((db) =>
				db.exec(
					`insert into "customers" ("id", "email") values ('00000000-0000-4000-8000-000000000001', 'a@example.com');`,
				),
			);
			await renameByHand();

			expect(
				await run([
					"migrate",
					"--dry-run",
					"--json",
					"--rename",
					"clients=customers",
				]),
			).toBe(0);
			const planned = migration().statements;
			expect(planned[0]).toMatchObject({
				sql: `ALTER TABLE "clients" RENAME TO "customers";`,
				kind: "alter",
			});

			expect(
				await run(["migrate", "--yes", "--rename", "clients=customers"]),
			).toBe(0);
			expect(await tables()).toEqual([
				"customers",
				"ledger_entries",
				"senly_migration_state",
				"senly_tables",
			]);
			const rows = await withDb(
				async (db) => (await db.query(`select "email" from "customers"`)).rows,
			);
			expect(rows).toEqual([{ email: "a@example.com" }]);
			const registry = await withDb(
				async (db) =>
					(await db.query(`select "table_name" from "senly_tables" order by 1`))
						.rows,
			);
			expect(registry).toEqual([
				{ table_name: "customers" },
				{ table_name: "ledger_entries" },
			]);
			expect(await run(["migrate", "--json"])).toBe(0);
			expect(migration().upToDate).toBe(true);
		}, 60_000);

		it("puts the rename in a generated migration file", async () => {
			expect(await run(["migrate", "--yes"])).toBe(0);
			await renameByHand();

			expect(
				await run([
					"generate",
					"--yes",
					"--json",
					"--rename",
					"clients=customers",
				]),
			).toBe(0);
			const content = await readFile(
				join(cwd, String(migration().path)),
				"utf8",
			);
			expect(content).toContain(`ALTER TABLE "clients" RENAME TO "customers";`);
			expect(await tables()).toEqual([
				"clients",
				"ledger_entries",
				"senly_migration_state",
				"senly_tables",
			]);
		}, 60_000);

		it("rejects a pair that matches no refused rename and names it", async () => {
			expect(await run(["migrate", "--yes"])).toBe(0);
			await renameByHand();

			expect(
				await run([
					"migrate",
					"--yes",
					"--json",
					"--rename",
					"ledger_entries=customers",
				]),
			).toBe(2);
			const document = failure();
			expect(document.reason).toBe("rename_not_matched");
			expect(document.message).toContain("ledger_entries");
			expect(document.data).toEqual({
				from: "ledger_entries",
				to: "customers",
			});
			expect(await tables()).toEqual([
				"clients",
				"ledger_entries",
				"senly_migration_state",
				"senly_tables",
			]);
		}, 60_000);

		it("rejects a value that is not old=new with exit 2", async () => {
			expect(
				await run(["migrate", "--yes", "--json", "--rename", "clients"]),
			).toBe(2);
			expect(failure().reason).toBe("invalid_rename");
			expect(await tables()).toEqual([]);
		}, 60_000);
	});

	it("blocks a table the schema renamed from one Senly recorded, even with a column change", async () => {
		expect(await run(["migrate", "--yes"])).toBe(0);
		vi.stubEnv("SENLY_FIXTURE_RENAMED", "1");
		const reason = `"customers" in the database belongs to the application, which no longer declares it and would get "clients" created empty, so this looks like a rename. Rename the table by hand with ALTER TABLE "customers" RENAME TO "clients"; or, if nothing uses "customers", drop it by hand.`;

		for (const flags of [[], ["--dry-run"]]) {
			expect(await run(["migrate", "--yes", "--json", ...flags])).toBe(1);
			const document = failure();
			expect(document.reason).toBe("migration_blocked");
			expect(document.data.refusals).toEqual([
				{ table: "clients", column: null, reason },
			]);
		}
		expect(await tables()).toEqual([
			"customers",
			"ledger_entries",
			"senly_migration_state",
			"senly_tables",
		]);
	}, 60_000);

	it("prints Better Auth's own migrate command when the plugin is configured", async () => {
		vi.stubEnv("SENLY_FIXTURE_BETTER_AUTH", "1");
		await writeFile(join(cwd, "package-lock.json"), "{}");
		expect(await run(["migrate", "--dry-run"])).toBe(0);
		expect(last.stdout).toBe("");
		expect(last.stderr).toContain("Better Auth manages its own tables");
		expect(last.stderr).toContain("npx auth@latest migrate");
		expect(await run(["migrate", "--dry-run", "--json"])).toBe(0);
		expect(stdoutJson().next).toEqual([
			expect.objectContaining({
				command: "npx auth@latest migrate",
				argv: ["npx", "auth@latest", "migrate"],
			}),
		]);
	}, 60_000);
});

describe("generate", () => {
	it("shows the planned operations and path before writing SQL in a terminal", async () => {
		expect(
			await run(["generate", "--output", "shop.sql"], { terminal: true }),
		).toBe(0);
		expect(last.stderr).toMatch(/customers\s+Create/);
		expect(last.stderr).toContain("shop.sql");
		expect(last.stderr).not.toContain('create table "customers"');
		expect(await readFile(join(cwd, "shop.sql"), "utf8")).toContain(
			'create table "customers"',
		);
		expect(await tables()).toEqual([]);
	}, 60000);

	it("writes one file whose content is the plan, without touching the database", async () => {
		const plan = await withDb(async (db) =>
			diffSchema({
				schema,
				live: await introspect({
					dialect: "postgres",
					query: (sql, params) => db.query(sql, params),
				}),
				dialect: "postgres",
			}),
		);

		expect(await run(["generate", "--yes", "--json"])).toBe(0);
		const file = String(migration().path);
		expect(stdoutJson().outcome).toBe("created");
		expect(file).toMatch(/^senly\/migrations\/\d{14}_create_tables\.sql$/);
		expect(migration().statements).toEqual(plan.statements);
		expect(await readdir(join(cwd, "senly/migrations"))).toHaveLength(1);
		expect(await readFile(join(cwd, file), "utf8")).toBe(
			renderMigrationSQL(plan, "postgres"),
		);
		expect(await tables()).toEqual([]);
	}, 60_000);

	it("prints only the file path on stdout", async () => {
		expect(await run(["generate", "--yes"])).toBe(0);
		expect(last.stdout).toMatch(
			/^senly\/migrations\/\d{14}_create_tables\.sql\n$/,
		);
		expect(last.stderr).toMatch(/Created\s+senly\/migrations\//);
	}, 60_000);

	it("writes a new file without --yes and asks only to replace an existing one", async () => {
		expect(await run(["generate", "--json"])).toBe(0);
		expect(stdoutJson().outcome).toBe("created");
		expect(await readdir(join(cwd, "senly/migrations"))).toHaveLength(1);

		await writeFile(join(cwd, "exact.sql"), "-- old\n");
		expect(await run(["generate", "--output", "exact.sql", "--json"])).toBe(2);
		expect(last.stdout).toBe("");
		expect(failure().reason).toBe("confirmation_required");
		expect(failure().data.option).toBe("--yes");
		expect(await readFile(join(cwd, "exact.sql"), "utf8")).toBe("-- old\n");

		const { prompts, asked } = fakePrompts([false]);
		expect(
			await run(["generate", "--output", "exact.sql"], {
				terminal: true,
				prompts,
			}),
		).toBe(130);
		expect(asked).toHaveLength(1);
		expect(await readFile(join(cwd, "exact.sql"), "utf8")).toBe("-- old\n");

		expect(
			await run(["generate", "--output", "exact.sql", "--yes", "--json"]),
		).toBe(0);
		expect(await readFile(join(cwd, "exact.sql"), "utf8")).toContain(
			"create table",
		);
	}, 60_000);

	it("honours --output and --name", async () => {
		expect(
			await run([
				"generate",
				"--yes",
				"--json",
				"--output",
				"db/sql",
				"--name",
				"First Run",
			]),
		).toBe(0);
		expect(migration().path).toMatch(/^db\/sql\/\d{14}_first_run\.sql$/);
		expect(
			await run(["generate", "--yes", "--json", "--output", "exact.sql"]),
		).toBe(0);
		expect(migration().path).toBe("exact.sql");
	}, 60_000);

	it("writes no file when the database is up to date", async () => {
		expect(await run(["migrate", "--yes"])).toBe(0);
		expect(await run(["generate", "--yes", "--json"])).toBe(0);
		expect(stdoutJson()).toEqual({
			migration: { path: null, statements: [], steps: [] },
			outcome: "unchanged",
		});
		expect(await readdir(cwd)).toEqual([]);
	}, 60_000);

	it("points at the file it already wrote instead of writing the same plan twice", async () => {
		expect(await run(["generate", "--yes", "--json"])).toBe(0);
		const first = String(migration().path);

		expect(await run(["generate", "--yes", "--json"])).toBe(0);
		expect(stdoutJson().outcome).toBe("unchanged");
		expect(migration().path).toBe(first);
		expect(await readdir(join(cwd, "senly/migrations"))).toHaveLength(1);

		expect(await run(["generate", "--yes"])).toBe(0);
		expect(last.stdout).toBe(`${first}\n`);
		expect(last.stderr).toContain(`Already written`);
	}, 60_000);
});

describe("renderMigrationSQL", () => {
	it("starts with the session settings and keeps statements in plan order", () => {
		const sql = renderMigrationSQL(
			{
				session: ["set timezone = 'UTC';"],
				statements: [
					{ sql: 'create table "a" ("id" int);', table: "a", kind: "create" },
					{ sql: 'create table "b" ("id" int);', table: "b", kind: "create" },
				],
				refusals: [],
				upToDate: false,
			},
			"postgres",
		);
		const body = sql
			.split("\n")
			.filter((line) => !line.startsWith("--") && line !== "");
		expect(body).toEqual([
			"set timezone = 'UTC';",
			'create table "a" ("id" int);',
			'create table "b" ("id" int);',
		]);
	});

	it("wraps MySQL statements with inner semicolons in a delimiter block", () => {
		const trigger =
			"create trigger `t` before update on `a` for each row begin signal sqlstate '45000'; end;";
		const sql = renderMigrationSQL(
			{
				session: [],
				statements: [
					{ sql: "drop trigger if exists `t`;", table: "a", kind: "alter" },
					{ sql: trigger, table: "a", kind: "alter" },
				],
				refusals: [],
				upToDate: false,
			},
			"mysql",
		);
		const body = sql
			.split("\n")
			.filter((line) => !line.startsWith("--") && line !== "");
		expect(body).toEqual([
			"drop trigger if exists `t`;",
			"delimiter $$",
			`${trigger}$$`,
			"delimiter ;",
		]);
	});
});

describe("applyPlan", () => {
	const statement = {
		sql: 'create table "a" ("id" int);',
		table: "a",
		kind: "create" as const,
	};

	const failOn =
		(failing: string, log: string[]): QueryFn =>
		async (sql) => {
			log.push(sql);
			if (sql === failing) throw new Error(`${failing} broke`);
			return { rows: [] };
		};

	const capture = async (promise: Promise<unknown>): Promise<CliError> => {
		try {
			await promise;
		} catch (error) {
			if (error instanceof CliError) return error;
			throw error;
		}
		throw new Error("expected a CliError");
	};

	it.each(["set timezone = 'UTC';", "begin", "commit"])(
		"reports a failing %s as migration_failed",
		async (failing) => {
			const log: string[] = [];
			const error = await capture(
				applyPlan(
					"postgres",
					failOn(failing, log),
					["set timezone = 'UTC';"],
					[statement],
					"npx @senly/cli migrate",
				),
			);
			expect(error.reason).toBe("migration_failed");
			expect(error.rows).toContainEqual(["Cause", `${failing} broke`]);
			expect(error.rows).toContainEqual(["State", "Nothing was changed."]);
			expect(error.fix).toEqual({
				text: "Fix the error above, then run:",
				command: "npx @senly/cli migrate",
			});
			if (failing === "commit") expect(log.at(-1)).toBe("rollback");
		},
	);

	it("reports no commit when a PostgreSQL plan rolls back, and one when it commits", async () => {
		const commits: string[] = [];
		await capture(
			applyPlan(
				"postgres",
				failOn(statement.sql, []),
				[],
				[statement],
				"npx @senly/cli migrate",
				() => commits.push("rolled back plan"),
			),
		);
		expect(commits).toEqual([]);

		await applyPlan(
			"postgres",
			failOn("never", []),
			[],
			[statement],
			"npx @senly/cli migrate",
			() => commits.push("committed plan"),
		);
		expect(commits).toEqual(["committed plan"]);
	});

	it("tells MySQL users how many changes are in place", async () => {
		const second = { ...statement, sql: 'create table "b" ("id" int);' };
		const error = await capture(
			applyPlan(
				"mysql",
				failOn(second.sql, []),
				[],
				[statement, second],
				"npx @senly/cli migrate",
			),
		);
		expect(error.reason).toBe("migration_failed");
		expect(error.rows).toContainEqual([
			"State",
			expect.stringContaining("1 of 2 changes are in place"),
		]);
	});
});

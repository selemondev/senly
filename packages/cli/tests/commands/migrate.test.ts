import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { diffSchema, introspect } from "@senly/schema/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderMigrationSQL } from "../../src/commands/generate";
import { applyPlan } from "../../src/commands/migrate";
import { CliError } from "../../src/core/errors";
import { main, runCli } from "../../src/main";
import { schema } from "../fixtures/migrate-app/schema";
import { useNpxRunner } from "../npx-runner";

useNpxRunner();

class ExitCalled extends Error {
	constructor(readonly code: number) {
		super(`process.exit(${code})`);
	}
}

const BILLING = fileURLToPath(
	new URL("../fixtures/migrate-app/billing.ts", import.meta.url),
);

let cwd: string;
let data: string;
let stdout: string[];

beforeEach(async () => {
	cwd = await mkdtemp(join(tmpdir(), "senly-migrate-"));
	data = await mkdtemp(join(tmpdir(), "senly-migrate-db-"));
	vi.stubEnv("SENLY_FIXTURE_DATA_DIR", data);
	vi.stubEnv("SENLY_FIXTURE_BETTER_AUTH", "");
	vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
		stdout.push(String(chunk));
		return true;
	});
	vi.spyOn(process.stderr, "write").mockImplementation(() => true);
	vi.spyOn(process, "exit").mockImplementation((code) => {
		throw new ExitCalled(Number(code));
	});
});

afterEach(async () => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	await rm(cwd, { recursive: true, force: true });
	await rm(data, { recursive: true, force: true });
});

const run = async (...args: string[]): Promise<number> => {
	stdout = [];
	try {
		await runCli(main, [...args, "--cwd", cwd, "--config", BILLING]);
	} catch (error) {
		if (error instanceof ExitCalled) return error.code;
		throw error;
	}
	return -1;
};

interface Document {
	ok: boolean;
	data?: Record<string, unknown>;
	error?: { code: string; message: string; why: string; fix: string };
}

const json = (): Document => JSON.parse(stdout.join(""));
const data$ = (): Record<string, unknown> => json().data ?? {};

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
	it("creates the tables with --yes, then reports up to date", async () => {
		expect(await run("migrate", "--yes", "--json")).toBe(0);
		const first = data$();
		expect(first.upToDate).toBe(false);
		expect(first.applied).toBeGreaterThan(0);
		expect(await tables()).toEqual(
			expect.arrayContaining(["customers", "ledger_entries"]),
		);

		expect(await run("migrate", "--yes")).toBe(0);
		expect(stdout.join("")).toContain("Already up to date");
		expect(await run("migrate", "--json")).toBe(0);
		expect(data$()).toMatchObject({ upToDate: true, applied: 0 });
	}, 60_000);

	it("prints the plan grouped by table and changes nothing with --dry-run", async () => {
		expect(await run("migrate", "--dry-run")).toBe(0);
		const text = stdout.join("");
		expect(text).toMatch(/changes across 2 tables/);
		expect(text).toContain('create table "customers"');
		expect(text).toContain("Record Senly's tables in senly_tables");
		expect(text).toContain("Dry run: nothing was changed.");
		expect(await tables()).toEqual([]);
		expect(await readdir(cwd)).toEqual([]);
	}, 60_000);

	it("records Senly's tables as one change in a database migrated before the record existed", async () => {
		expect(await run("migrate", "--yes")).toBe(0);
		await withDb((db) => db.exec(`drop table "senly_tables";`));

		expect(await run("migrate", "--dry-run")).toBe(0);
		const text = stdout.join("");
		expect(text).toMatch(/\b1 change\b(?! across)/);
		expect(text).toContain("Record Senly's tables in senly_tables");
		expect(text).not.toContain('create table "customers"');

		expect(await run("migrate", "--yes", "--json")).toBe(0);
		expect(data$()).toMatchObject({ upToDate: false, applied: 1 });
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
		expect(await run("migrate", "--json")).toBe(0);
		expect(data$().upToDate).toBe(true);
	}, 60_000);

	it("refuses without --yes when there's no terminal to ask in", async () => {
		expect(await run("migrate", "--json")).toBe(3);
		expect(json()).toMatchObject({
			ok: false,
			error: { code: "CONFIRM_REQUIRED" },
		});
		expect(json().error?.fix).toMatch(/^npx @senly\/cli migrate .*--yes$/);
		expect(await tables()).toEqual([]);
	}, 60_000);

	it("keeps exit 3 when closing the database fails afterwards", async () => {
		vi.stubEnv("SENLY_FIXTURE_CLOSE_FAILS", "1");
		expect(await run("migrate", "--json")).toBe(3);
		expect(json().error?.code).toBe("CONFIRM_REQUIRED");
	}, 60_000);

	it("holds back data loss with exit 3 until --accept-data-loss", async () => {
		expect(await run("migrate", "--yes")).toBe(0);
		await withDb((db) =>
			db.exec(`alter table "customers" add column "nickname" text;`),
		);

		expect(await run("migrate", "--yes", "--json")).toBe(3);
		const { error } = json();
		expect(error?.code).toBe("DATA_LOSS_REFUSED");
		expect(error?.why).toContain("customers.nickname");
		expect(error?.fix).toMatch(/--accept-data-loss$/);

		expect(await run("migrate", "--yes", "--accept-data-loss")).toBe(0);
		const columns = await withDb(
			async (db) =>
				(
					await db.query<{ column_name: string }>(
						"select column_name from information_schema.columns where table_name = 'customers'",
					)
				).rows,
		);
		expect(columns.map((row) => row.column_name)).not.toContain("nickname");
	}, 60_000);

	it("adds an enum label before the statements that use it", async () => {
		expect(await run("migrate", "--yes")).toBe(0);
		await withDb((db) =>
			db.exec(
				`alter table "customers" drop column "status"; drop type "customer_status"; create type "customer_status" as enum ('active');`,
			),
		);

		expect(await run("migrate", "--yes", "--json")).toBe(0);
		const statements = data$().statements;
		expect(JSON.stringify(statements)).toMatch(/add value/i);
		const labels = await withDb(
			async (db) =>
				(
					await db.query<{ enumlabel: string }>(
						"select enumlabel from pg_enum join pg_type on pg_type.oid = enumtypid where typname = 'customer_status' order by enumsortorder",
					)
				).rows,
		);
		expect(labels.map((row) => row.enumlabel)).toEqual(["active", "archived"]);
		expect(await run("migrate", "--json")).toBe(0);
		expect(data$().upToDate).toBe(true);
	}, 60_000);

	it("doesn't offer --accept-data-loss for a change it can't make even then", async () => {
		expect(await run("migrate", "--yes")).toBe(0);
		await withDb((db) =>
			db.exec(`alter table "customers" drop column "email";`),
		);

		for (const flags of [[], ["--accept-data-loss"]]) {
			expect(await run("migrate", "--yes", "--json", ...flags)).toBe(3);
			const { error } = json();
			expect(error?.code).toBe("MIGRATION_BLOCKED");
			expect(error?.why).toContain("email");
			expect(error?.fix).toMatch(/^make the change above/);
		}
	}, 60_000);

	it("blocks an index whose name another table holds, naming both", async () => {
		expect(await run("migrate", "--yes")).toBe(0);
		await withDb((db) =>
			db.exec(
				`drop index "ledger_entries_customer_idx"; create table "legacy_entries" ("customer_id" uuid); create index "ledger_entries_customer_idx" on "legacy_entries" ("customer_id");`,
			),
		);

		for (const flags of [[], ["--accept-data-loss"]]) {
			expect(await run("migrate", "--yes", "--json", ...flags)).toBe(3);
			const { error } = json();
			expect(error?.code).toBe("MIGRATION_BLOCKED");
			expect(error?.why).toBe(
				`ledger_entries: The index "ledger_entries_customer_idx" cannot be created: "ledger_entries_customer_idx" already names an index on "legacy_entries", and PostgreSQL table and index names are unique per schema. Rename the index in the schema, or rename or drop the one in the database.`,
			);
		}
		expect(await run("migrate", "--yes")).toBe(3);
		expect(stdout.join("")).toContain(
			`ledger_entries: The index "ledger_entries_customer_idx" cannot be created`,
		);
	}, 60_000);

	it("blocks a table that looks like a rename of one the schema no longer has, even with --accept-data-loss", async () => {
		expect(await run("migrate", "--yes")).toBe(0);
		await withDb((db) =>
			db.exec(
				`alter table "customers" rename to "clients"; alter index "customers_pkey" rename to "clients_pkey"; alter index "customers_email_unique" rename to "clients_email_unique";`,
			),
		);
		const why = `customers: "clients" in the database has the same columns as "customers", which this migration would create empty, so this looks like a rename. Rename the table by hand with ALTER TABLE "clients" RENAME TO "customers"; or, if nothing uses "clients", drop it by hand.`;

		for (const flags of [[], ["--accept-data-loss"]]) {
			expect(await run("migrate", "--yes", "--json", ...flags)).toBe(3);
			const { error } = json();
			expect(error?.code).toBe("MIGRATION_BLOCKED");
			expect(error?.why).toBe(why);
		}
		expect(await run("migrate", "--yes")).toBe(3);
		expect(stdout.join("")).toContain(why);
		expect(await tables()).toEqual([
			"clients",
			"ledger_entries",
			"senly_tables",
		]);
	}, 60_000);

	describe("--rename", () => {
		const renameByHand = (): Promise<void> =>
			withDb((db) => db.exec(`alter table "customers" rename to "clients";`));

		it("applies the rename before the registry update and keeps the rows", async () => {
			expect(await run("migrate", "--yes")).toBe(0);
			await withDb((db) =>
				db.exec(
					`insert into "customers" ("id", "email") values ('00000000-0000-4000-8000-000000000001', 'a@example.com');`,
				),
			);
			await renameByHand();

			expect(
				await run(
					"migrate",
					"--dry-run",
					"--json",
					"--rename",
					"clients=customers",
				),
			).toBe(0);
			const planned = data$().statements as { sql: string; kind: string }[];
			expect(planned[0]).toMatchObject({
				sql: `ALTER TABLE "clients" RENAME TO "customers";`,
				kind: "alter",
			});

			expect(
				await run("migrate", "--yes", "--rename", "clients=customers"),
			).toBe(0);
			expect(await tables()).toEqual([
				"customers",
				"ledger_entries",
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
			expect(await run("migrate", "--json")).toBe(0);
			expect(data$().upToDate).toBe(true);
		}, 60_000);

		it("puts the rename in a generated migration file", async () => {
			expect(await run("migrate", "--yes")).toBe(0);
			await renameByHand();

			expect(
				await run(
					"generate",
					"--yes",
					"--json",
					"--rename",
					"clients=customers",
				),
			).toBe(0);
			const content = await readFile(join(cwd, String(data$().file)), "utf8");
			expect(content).toContain(`ALTER TABLE "clients" RENAME TO "customers";`);
			expect(await tables()).toEqual([
				"clients",
				"ledger_entries",
				"senly_tables",
			]);
		}, 60_000);

		it("rejects a pair that matches no refused rename and names it", async () => {
			expect(await run("migrate", "--yes")).toBe(0);
			await renameByHand();

			expect(
				await run(
					"migrate",
					"--yes",
					"--json",
					"--rename",
					"ledger_entries=customers",
				),
			).toBe(3);
			const { error } = json();
			expect(error?.code).toBe("RENAME_NOT_MATCHED");
			expect(error?.message).toBe(
				"--rename ledger_entries=customers matches no table to rename",
			);
			expect(error?.why).toContain(
				`The rename of "ledger_entries" to "customers" matches no table this migration refuses to rename`,
			);
			expect(await tables()).toEqual([
				"clients",
				"ledger_entries",
				"senly_tables",
			]);
		}, 60_000);

		it("rejects a value that is not old=new with exit 2", async () => {
			expect(
				await run("migrate", "--yes", "--json", "--rename", "clients"),
			).toBe(2);
			expect(json().error?.code).toBe("INVALID_RENAME");
			expect(await tables()).toEqual([]);
		}, 60_000);
	});

	it("blocks a table the schema renamed from one Senly recorded, even with a column change", async () => {
		expect(await run("migrate", "--yes")).toBe(0);
		vi.stubEnv("SENLY_FIXTURE_RENAMED", "1");
		const why = `clients: "customers" in the database belongs to the application, which no longer declares it and would get "clients" created empty, so this looks like a rename. Rename the table by hand with ALTER TABLE "customers" RENAME TO "clients"; or, if nothing uses "customers", drop it by hand.`;

		for (const flags of [[], ["--accept-data-loss"]]) {
			expect(await run("migrate", "--yes", "--json", ...flags)).toBe(3);
			const { error } = json();
			expect(error?.code).toBe("MIGRATION_BLOCKED");
			expect(error?.why).toBe(why);
		}
		expect(await tables()).toEqual([
			"customers",
			"ledger_entries",
			"senly_tables",
		]);
	}, 60_000);

	it("prints Better Auth's own migrate command when the plugin is configured", async () => {
		vi.stubEnv("SENLY_FIXTURE_BETTER_AUTH", "1");
		expect(await run("migrate", "--dry-run")).toBe(0);
		const text = stdout.join("");
		expect(text).toContain("Better Auth manages its own tables");
		expect(text).toContain("npx auth@latest migrate");
		expect(await run("migrate", "--dry-run", "--json")).toBe(0);
		expect(data$().next).toEqual(["npx auth@latest migrate"]);
	}, 60_000);
});

describe("generate", () => {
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

		expect(await run("generate", "--yes", "--json")).toBe(0);
		const result = data$();
		const file = String(result.file);
		expect(file).toMatch(/^senly\/migrations\/\d{14}_create_tables\.sql$/);
		expect(result.statements).toEqual(plan.statements);
		expect(await readdir(join(cwd, "senly/migrations"))).toHaveLength(1);
		expect(await readFile(join(cwd, file), "utf8")).toBe(
			renderMigrationSQL(plan, "postgres"),
		);
		expect(await tables()).toEqual([]);
	}, 60_000);

	it("honours --out and --name", async () => {
		expect(
			await run(
				"generate",
				"--yes",
				"--json",
				"--out",
				"db/sql",
				"--name",
				"First Run",
			),
		).toBe(0);
		expect(data$().file).toMatch(/^db\/sql\/\d{14}_first_run\.sql$/);
		expect(await run("generate", "--yes", "--json", "--out", "exact.sql")).toBe(
			0,
		);
		expect(data$().file).toBe("exact.sql");
	}, 60_000);

	it("writes no file when the database is up to date", async () => {
		expect(await run("migrate", "--yes")).toBe(0);
		expect(await run("generate", "--yes", "--json")).toBe(0);
		expect(data$()).toEqual({ file: null, statements: [], existing: false });
		expect(await readdir(cwd)).toEqual([]);
	}, 60_000);

	it("points at the file it already wrote instead of writing the same plan twice", async () => {
		expect(await run("generate", "--yes", "--json")).toBe(0);
		const first = String(data$().file);
		expect(data$().existing).toBe(false);

		expect(await run("generate", "--yes", "--json")).toBe(0);
		expect(data$()).toMatchObject({ file: first, existing: true });
		expect(await readdir(join(cwd, "senly/migrations"))).toHaveLength(1);

		expect(await run("generate", "--yes")).toBe(0);
		expect(stdout.join("")).toContain(`Already generated: ${first}`);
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
		(failing: string, log: string[]) =>
		async (sql: string): Promise<{ rows: Record<string, unknown>[] }> => {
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
		"reports a failing %s as MIGRATION_FAILED",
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
			expect(error.code).toBe("MIGRATION_FAILED");
			expect(error.why).toContain(`${failing} broke`);
			expect(error.why).toContain("Nothing was changed");
			expect(error.fix).toBe(
				"fix the error above, then run npx @senly/cli migrate",
			);
			if (failing === "commit") expect(log.at(-1)).toBe("rollback");
		},
	);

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
		expect(error.code).toBe("MIGRATION_FAILED");
		expect(error.why).toContain("1 of 2 changes are in place");
	});
});

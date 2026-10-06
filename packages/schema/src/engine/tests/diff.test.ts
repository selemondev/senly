import { describe, expect, it } from "vitest";

import { column } from "@/builder/column";
import { foreignKey, index, unique } from "@/builder/constraints";
import { defineTable } from "@/builder/table";
import { buildSchema } from "@/engine/compiler";
import { diffSchema } from "@/engine/diff/plan";
import { generateSQL } from "@/engine/generators/sql";
import type {
	LiveColumn,
	LiveSchema,
	LiveTable,
	QueryFn,
} from "@/engine/introspect/index";
import { introspect } from "@/engine/introspect/index";

const Plan = { free: "free", pro: "pro" } as const;

const accounts = defineTable(
	"accounts",
	{
		id: column.id(),
		externalId: column.uuid("external_id").notNull(),
		email: column.string("email", { length: 64 }).notNull(),
		bio: column.text("bio"),
		plan: column.enumOf("plan", Plan).notNull(),
		balance: column.decimal("balance", { precision: 12, scale: 2 }).notNull(),
		logins: column.integer("logins").default(0).notNull(),
		verified: column.boolean("verified").default(false).notNull(),
		settings: column.json("settings"),
		birthday: column.date("birthday"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		emailUnique: unique("accounts_email_unique").on(table.email),
		createdIdx: index("accounts_created_idx").on(table.createdAt),
	}),
);

const schema = buildSchema({ tables: { accounts } });

const col = (
	name: string,
	type: string,
	nullable = false,
	defaultValue: string | null = null,
): LiveColumn => ({ name, type, nullable, default: defaultValue });

// What MySQL 8 reports for `accounts` once the generated DDL has run.
const mysqlAccounts = (): LiveTable => ({
	name: "accounts",
	columns: [
		col("id", "bigint"),
		col("external_id", "varchar(36)"),
		col("email", "varchar(64)"),
		col("bio", "text", true),
		col("plan", "enum('free','pro')"),
		col("balance", "decimal(12,2)"),
		col("logins", "int", false, "0"),
		col("verified", "tinyint(1)", false, "0"),
		col("settings", "json", true),
		col("birthday", "date", true),
		col("created_at", "datetime(6)", false, "CURRENT_TIMESTAMP(6)"),
	],
	indexes: [
		{ name: "PRIMARY", columns: ["id"], unique: true },
		{ name: "accounts_email_unique", columns: ["email"], unique: true },
		{ name: "accounts_created_idx", columns: ["created_at"], unique: false },
	],
});

// What PostgreSQL reports for `accounts` once the generated DDL has run.
const postgresAccounts = (): LiveTable => ({
	name: "accounts",
	columns: [
		col("id", "bigint"),
		col("external_id", "uuid"),
		col("email", "character varying(64)"),
		col("bio", "text", true),
		col("plan", "plan_enum"),
		col("balance", "numeric(12,2)"),
		col("logins", "integer", false, "0"),
		col("verified", "boolean", false, "false"),
		col("settings", "jsonb", true),
		col("birthday", "date", true),
		col("created_at", "timestamp(6) with time zone"),
	],
	indexes: [
		{ name: "accounts_pkey", columns: ["id"], unique: true },
		{ name: "accounts_email_unique", columns: ["email"], unique: true },
		{ name: "accounts_created_idx", columns: ["created_at"], unique: false },
	],
});

const withColumn = (
	table: LiveTable,
	name: string,
	patch: Partial<LiveColumn>,
): LiveTable => ({
	...table,
	columns: table.columns.map((entry) =>
		entry.name === name ? { ...entry, ...patch } : entry,
	),
});

const postgres = (table: LiveTable): LiveSchema => ({
	dialect: "postgres",
	tables: [table],
});

describe("introspect (MySQL)", () => {
	const columnRows = [
		["accounts", "id", "bigint(20)", "NO", null],
		["accounts", "logins", "int(11)", "NO", "0"],
		["accounts", "verified", "tinyint(1)", "NO", "0"],
		["accounts", "Email", "VARCHAR(64)", "NO", null],
		["accounts", "bio", "text", "YES", null],
		["orders", "id", "bigint", "NO", null],
	].map(([table, name, type, nullable, defaultValue]) => ({
		TABLE_NAME: table,
		COLUMN_NAME: name,
		COLUMN_TYPE: type,
		IS_NULLABLE: nullable,
		COLUMN_DEFAULT: defaultValue,
	}));
	const statisticsRows = [
		["accounts", "PRIMARY", 0, "id", null],
		["accounts", "accounts_email_unique", "0", "Email", null],
		["accounts", "accounts_login_idx", 1, "logins", null],
		["accounts", "accounts_login_idx", 1, "verified", null],
		["accounts", "accounts_lower_idx", 1, null, "lower(`bio`)"],
	].map(([table, name, nonUnique, columnName, expression]) => ({
		table_name: table,
		index_name: name,
		non_unique: nonUnique,
		column_name: columnName,
		expression,
	}));

	const fakeQuery =
		(calls: { sql: string; params?: unknown[] }[]): QueryFn =>
		async (sql, params) => {
			calls.push({ sql, params });
			if (/information_schema\.columns/i.test(sql)) return { rows: columnRows };
			if (/information_schema\.statistics/i.test(sql)) {
				return { rows: statisticsRows };
			}
			throw new Error(`unexpected query: ${sql}`);
		};

	it("maps information_schema rows to live tables, columns and indexes", async () => {
		const calls: { sql: string; params?: unknown[] }[] = [];
		const live = await introspect({
			dialect: "mysql",
			query: fakeQuery(calls),
			schema: "billing",
		});

		expect(live.dialect).toBe("mysql");
		expect(live.tables.map((table) => table.name)).toEqual([
			"accounts",
			"orders",
		]);
		const accountsTable = live.tables[0];
		expect(accountsTable?.columns).toEqual([
			col("id", "bigint"),
			col("logins", "int", false, "0"),
			col("verified", "tinyint(1)", false, "0"),
			col("Email", "varchar(64)"),
			col("bio", "text", true),
		]);
		expect(accountsTable?.indexes).toEqual([
			{ name: "PRIMARY", columns: ["id"], unique: true },
			{ name: "accounts_email_unique", columns: ["Email"], unique: true },
			{
				name: "accounts_login_idx",
				columns: ["logins", "verified"],
				unique: false,
			},
			{
				name: "accounts_lower_idx",
				columns: ["lower(`bio`)"],
				unique: false,
			},
		]);
		expect(live.tables[1]?.indexes).toEqual([]);
		expect(calls).toHaveLength(2);
		for (const call of calls) expect(call.params).toEqual(["billing"]);
	});

	it("reads the connection's current database when no schema is given", async () => {
		const calls: { sql: string; params?: unknown[] }[] = [];
		await introspect({ dialect: "mysql", query: fakeQuery(calls) });

		for (const call of calls) {
			expect(call.sql).toContain("database()");
			expect(call.params ?? []).toEqual([]);
		}
	});
});

describe("diffSchema", () => {
	it("treats the MySQL catalog types the generator produces as up to date", () => {
		const plan = diffSchema({
			schema,
			live: { dialect: "mysql", tables: [mysqlAccounts()] },
			dialect: "mysql",
		});
		expect(plan).toEqual({
			statements: [],
			refusals: [],
			session: [],
			upToDate: true,
		});
	});

	it("treats the PostgreSQL catalog types the generator produces as up to date", () => {
		const plan = diffSchema({
			schema,
			live: postgres(postgresAccounts()),
			dialect: "postgres",
		});
		expect(plan.upToDate).toBe(true);
	});

	it("widens a varchar without refusing", () => {
		const plan = diffSchema({
			schema,
			live: postgres(
				withColumn(postgresAccounts(), "email", {
					type: "character varying(32)",
				}),
			),
			dialect: "postgres",
		});
		expect(plan.refusals).toEqual([]);
		expect(plan.statements).toEqual([
			{
				sql: `alter table "accounts" alter column "email" type varchar(64) collate pg_catalog.ucs_basic using "email"::varchar(64);`,
				table: "accounts",
				kind: "alter",
			},
		]);
		expect(plan.session.length).toBeGreaterThan(0);
	});

	it("refuses a narrowing type change unless data loss is accepted", () => {
		const live = postgres(
			withColumn(postgresAccounts(), "email", {
				type: "character varying(128)",
			}),
		);
		const refused = diffSchema({ schema, live, dialect: "postgres" });
		expect(refused.statements).toEqual([]);
		expect(refused.upToDate).toBe(false);
		expect(refused.refusals).toEqual([
			expect.objectContaining({ table: "accounts", column: "email" }),
		]);

		const accepted = diffSchema({
			schema,
			live,
			dialect: "postgres",
			acceptDataLoss: true,
		});
		expect(accepted.refusals).toEqual([]);
		expect(accepted.statements.map((entry) => entry.kind)).toEqual(["alter"]);
	});

	it("drops NOT NULL freely but refuses to add it", () => {
		const relaxed = diffSchema({
			schema: buildSchema({
				tables: {
					accounts: defineTable("accounts", {
						id: column.id(),
						bio: column.text("bio"),
					}),
				},
			}),
			live: postgres({
				name: "accounts",
				columns: [col("id", "bigint"), col("bio", "text", false)],
				indexes: [],
			}),
			dialect: "postgres",
		});
		expect(relaxed.statements).toEqual([
			{
				sql: `alter table "accounts" alter column "bio" drop not null;`,
				table: "accounts",
				kind: "alter",
			},
		]);

		const tightened = diffSchema({
			schema,
			live: postgres(
				withColumn(postgresAccounts(), "bio", { nullable: false }),
			),
			dialect: "postgres",
		});
		expect(tightened.refusals).toEqual([]);
		const strict = diffSchema({
			schema,
			live: postgres(
				withColumn(postgresAccounts(), "email", { nullable: true }),
			),
			dialect: "postgres",
		});
		expect(strict.statements).toEqual([]);
		expect(strict.refusals).toEqual([
			expect.objectContaining({ table: "accounts", column: "email" }),
		]);
		const forced = diffSchema({
			schema,
			live: postgres(
				withColumn(postgresAccounts(), "email", { nullable: true }),
			),
			dialect: "postgres",
			acceptDataLoss: true,
		});
		expect(forced.statements).toEqual([
			{
				sql: `alter table "accounts" alter column "email" set not null;`,
				table: "accounts",
				kind: "alter",
			},
		]);
	});

	it("changes a MySQL column with one modify statement", () => {
		const plan = diffSchema({
			schema,
			live: {
				dialect: "mysql",
				tables: [
					withColumn(mysqlAccounts(), "email", {
						type: "varchar(32)",
						nullable: true,
					}),
				],
			},
			dialect: "mysql",
			acceptDataLoss: true,
		});
		expect(plan.statements).toEqual([
			{
				sql: "alter table `accounts` modify column `email` varchar(64) character set utf8mb4 collate utf8mb4_0900_bin not null;",
				table: "accounts",
				kind: "alter",
			},
		]);
	});

	it("plans the MySQL generated key column a partial unique index needs", () => {
		const keyed = buildSchema({
			tables: {
				notes: defineTable(
					"notes",
					{
						id: column.id(),
						slug: column.string("slug", { length: 64 }).notNull(),
						archived: column.boolean("archived").default(false).notNull(),
					},
					(table) => ({
						liveSlug: unique("notes_live_slug_unique")
							.on(table.slug)
							.when(table.archived.eq(false)),
					}),
				),
			},
		});
		const empty = diffSchema({
			schema: keyed,
			live: { dialect: "mysql", tables: [] },
			dialect: "mysql",
		});
		const emulated = empty.statements.find((entry) =>
			entry.sql.includes("generated always as"),
		);
		expect(emulated).toBeDefined();

		const missingKey = diffSchema({
			schema: keyed,
			live: {
				dialect: "mysql",
				tables: [
					{
						name: "notes",
						columns: [
							col("id", "bigint"),
							col("slug", "varchar(64)"),
							col("archived", "tinyint(1)", false, "0"),
						],
						indexes: [],
					},
				],
			},
			dialect: "mysql",
		});
		expect(missingKey.refusals).toEqual([]);
		expect(missingKey.statements.map((entry) => entry.kind)).toEqual([
			"add-column",
			"add-index",
		]);
		expect(missingKey.statements[0]?.sql).toBe(emulated?.sql);
	});

	it("creates every MySQL table in generateSQL order, foreign keys and triggers last", () => {
		const owners = defineTable("owners", { id: column.id() });
		const pets = defineTable(
			"pets",
			{ id: column.id(), ownerId: column.bigint("owner_id").notNull() },
			(table) => ({
				ownerFk: foreignKey("pets_owner_id_fk")
					.columns(table.ownerId)
					.references((schema) => schema.owners!.id!)
					.onDelete("cascade"),
			}),
		);
		const related = buildSchema({ tables: { owners, pets, accounts } });
		const generated = generateSQL({ dialect: "mysql", schema: related }).sql;
		const plan = diffSchema({
			schema: related,
			live: { dialect: "mysql", tables: [] },
			dialect: "mysql",
		});

		expect(plan.session).toEqual(generated.slice(0, plan.session.length));
		expect(plan.statements.map((entry) => entry.sql)).toEqual(
			generated.slice(plan.session.length),
		);
		expect(
			plan.statements.some((entry) => entry.sql.startsWith("create trigger")),
		).toBe(true);
	});

	it("creates a PostgreSQL enum type only when the database lacks it", () => {
		const enumSchema = buildSchema({
			tables: {
				accounts: defineTable("accounts", {
					id: column.id(),
					plan: column.enumOf("plan", Plan, { enumName: "account_plan" }),
				}),
				invoices: defineTable("invoices", {
					id: column.id(),
					plan: column.enumOf("plan", Plan, { enumName: "account_plan" }),
				}),
			},
		});
		const plan = diffSchema({
			schema: enumSchema,
			live: postgres({
				name: "accounts",
				columns: [col("id", "bigint"), col("plan", "account_plan", true)],
				indexes: [],
			}),
			dialect: "postgres",
		});
		expect(plan.statements.map((entry) => entry.sql)).toEqual([
			expect.stringMatching(/^create table "invoices"/),
		]);
	});
});

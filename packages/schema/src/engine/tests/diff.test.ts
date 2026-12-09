import { describe, expect, it } from "vitest";

import { column } from "@/builder/column";
import { check, foreignKey, index, unique } from "@/builder/constraints";
import { defineTable } from "@/builder/table";
import { buildSchema } from "@/engine/compiler";
import { diffSchema, RenameError } from "@/engine/diff/plan";
import type { MigrationPlan, PlannedStatement } from "@/engine/diff/plan";
import { generateSQL, renderTableSQL } from "@/engine/generators/sql";
import type {
	LiveColumn,
	LiveConstraint,
	LiveSchema,
	LiveTable,
	QueryFn,
} from "@/engine/introspect/index";
import { introspect } from "@/engine/introspect/index";
import type { TableIR } from "@/engine/ir";
import { registrySQL } from "@/engine/registry";
import { mysqlForeignKeyTriggerName } from "@/engine/validators/derived-names";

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

// The named objects the generated DDL leaves in the catalog: keys, checks, foreign keys, MySQL FK triggers.
const catalogObjects = (
	dialect: "postgres" | "mysql",
	table: TableIR,
): Pick<LiveTable, "constraints" | "triggers"> => {
	const rendered = renderTableSQL(dialect, table);
	return {
		constraints: [
			{
				name: dialect === "postgres" ? `${table.name}_pkey` : "PRIMARY",
				kind: "primary-key",
				definition: null,
				foreignKey: null,
			},
			...rendered.checks.map((entry) => ({
				name: entry.name,
				kind: "check" as const,
				definition: / check \((.*)\)$/s.exec(entry.sql)?.[1] ?? null,
				foreignKey: null,
			})),
			// MySQL reports emulated actions too: introspection reads them off their triggers.
			...table.foreignKeys.map(
				(foreignKey, position) =>
					({
						name: rendered.foreignKeys[position]?.name ?? foreignKey.name,
						kind: "foreign-key",
						definition: null,
						foreignKey: {
							columns: foreignKey.columns.map((column) => column.name),
							referencedTable: foreignKey.references.table,
							referencedColumns: [...foreignKey.references.columns],
							onDelete: foreignKey.onDelete ?? "no_action",
							onUpdate: foreignKey.onUpdate ?? "no_action",
						},
					}) satisfies LiveConstraint,
			),
		],
		triggers: rendered.triggers.map((entry) => entry.name),
	};
};

const accountsIR = schema.tables[0]!;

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
	...catalogObjects("mysql", accountsIR),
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
		col(
			"created_at",
			"timestamp(6) with time zone",
			false,
			"statement_timestamp()",
		),
	],
	indexes: [
		{ name: "accounts_pkey", columns: ["id"], unique: true },
		{ name: "accounts_email_unique", columns: ["email"], unique: true },
		{ name: "accounts_created_idx", columns: ["created_at"], unique: false },
	],
	...catalogObjects("postgres", accountsIR),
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

const bare = (name: string, columns: LiveColumn[]): LiveTable => ({
	name,
	columns,
	indexes: [],
	constraints: [],
	triggers: [],
});

const appOwned = (tables: LiveTable[]): Record<string, string> =>
	Object.fromEntries(tables.map((table) => [table.name, "app"]));

const postgres = (...tables: LiveTable[]): LiveSchema => ({
	dialect: "postgres",
	schema: "public",
	tables,
	enums: [{ name: "plan_enum", labels: ["free", "pro"] }],
	owners: appOwned(tables),
});

const mysql = (...tables: LiveTable[]): LiveSchema => ({
	dialect: "mysql",
	schema: "billing",
	tables,
	enums: [],
	owners: appOwned(tables),
});

const ddl = (plan: MigrationPlan): PlannedStatement[] =>
	plan.statements.filter((entry) => entry.kind !== "registry");

type MysqlColumnRow = {
	TABLE_NAME: string;
	COLUMN_NAME: string;
	COLUMN_TYPE: string;
	IS_NULLABLE: "YES" | "NO";
	COLUMN_DEFAULT: string | null;
};

type MysqlStatisticRow = {
	table_name: string;
	index_name: string;
	non_unique: number | string;
	column_name: string | null;
	expression: string | null;
};

type MysqlConstraintRow = {
	TABLE_NAME: string;
	CONSTRAINT_NAME: string;
	CONSTRAINT_TYPE: string;
	CHECK_CLAUSE: string | null;
};

type MysqlForeignKeyRow = {
	TABLE_NAME: string;
	CONSTRAINT_NAME: string;
	COLUMN_NAME: string;
	REFERENCED_TABLE_NAME: string;
	REFERENCED_COLUMN_NAME: string;
	DELETE_RULE: string;
	UPDATE_RULE: string;
};

type MysqlTriggerRow = {
	TABLE_NAME: string;
	TRIGGER_NAME: string;
	ACTION_STATEMENT: string;
};

interface MysqlCatalogRows {
	columns: MysqlColumnRow[];
	statistics: MysqlStatisticRow[];
	constraints: MysqlConstraintRow[];
	foreignKeys: MysqlForeignKeyRow[];
	triggers: MysqlTriggerRow[];
}

// Answers introspection's catalog queries from rows shaped like information_schema's.
const mysqlCatalog =
	(
		rows: MysqlCatalogRows,
		calls: { sql: string; params?: unknown[] }[] = [],
	): QueryFn =>
	async (sql, params) => {
		calls.push({ sql, params });
		if (/^select database\(\)/i.test(sql)) {
			return { rows: [{ name: "billing" }] };
		}
		if (/information_schema\.columns/i.test(sql)) return { rows: rows.columns };
		if (/information_schema\.statistics/i.test(sql)) {
			return { rows: rows.statistics };
		}
		if (/information_schema\.table_constraints/i.test(sql)) {
			return { rows: rows.constraints };
		}
		if (/information_schema\.referential_constraints/i.test(sql)) {
			return { rows: rows.foreignKeys };
		}
		if (/information_schema\.triggers/i.test(sql)) {
			return { rows: rows.triggers };
		}
		throw new Error(`unexpected query: ${sql}`);
	};

const columnRow = (
	table: string,
	name: string,
	type: string,
	nullable: "YES" | "NO",
	defaultValue: string | null,
) => ({
	TABLE_NAME: table,
	COLUMN_NAME: name,
	COLUMN_TYPE: type,
	IS_NULLABLE: nullable,
	COLUMN_DEFAULT: defaultValue,
});

const constraintRow = (
	table: string,
	name: string,
	type: string,
	clause: string | null,
) => ({
	TABLE_NAME: table,
	CONSTRAINT_NAME: name,
	CONSTRAINT_TYPE: type,
	CHECK_CLAUSE: clause,
});

describe("introspect (MySQL)", () => {
	const ordersCascade = mysqlForeignKeyTriggerName(
		"orders",
		"orders_account_id_fk",
		"delete",
	);
	const rows: MysqlCatalogRows = {
		columns: [
			columnRow("accounts", "id", "bigint(20)", "NO", null),
			columnRow("accounts", "logins", "int(11)", "NO", "0"),
			columnRow("accounts", "verified", "tinyint(1)", "NO", "0"),
			columnRow("accounts", "Email", "VARCHAR(64)", "NO", null),
			columnRow("accounts", "bio", "text", "YES", null),
			columnRow("orders", "id", "bigint", "NO", null),
			columnRow("orders", "account_id", "bigint", "NO", null),
		],
		statistics: (
			[
				["accounts", "PRIMARY", 0, "id", null],
				["accounts", "accounts_email_unique", "0", "Email", null],
				["accounts", "accounts_login_idx", 1, "logins", null],
				["accounts", "accounts_login_idx", 1, "verified", null],
				["accounts", "accounts_lower_idx", 1, null, "lower(`bio`)"],
			] satisfies [
				string,
				string,
				number | string,
				string | null,
				string | null,
			][]
		).map(([table, name, nonUnique, columnName, expression]) => ({
			table_name: table,
			index_name: name,
			non_unique: nonUnique,
			column_name: columnName,
			expression,
		})),
		constraints: [
			constraintRow("accounts", "PRIMARY", "PRIMARY KEY", null),
			constraintRow("accounts", "accounts_email_unique", "UNIQUE", null),
			constraintRow(
				"accounts",
				"accounts_bio_chk",
				"CHECK",
				"(`bio` <> _utf8mb4\\'\\')",
			),
			constraintRow("orders", "orders_account_id_fk", "FOREIGN KEY", null),
		],
		foreignKeys: [
			{
				TABLE_NAME: "orders",
				CONSTRAINT_NAME: "orders_account_id_fk",
				COLUMN_NAME: "account_id",
				REFERENCED_TABLE_NAME: "accounts",
				REFERENCED_COLUMN_NAME: "id",
				DELETE_RULE: "NO ACTION",
				UPDATE_RULE: "RESTRICT",
			},
		],
		triggers: [
			{
				TABLE_NAME: "accounts",
				TRIGGER_NAME: "accounts_fk_del",
				ACTION_STATEMENT: "set new.`bio` = 'x'",
			},
			{
				TABLE_NAME: "accounts",
				TRIGGER_NAME: ordersCascade,
				ACTION_STATEMENT: "delete from `orders` where `account_id` = old.`id`",
			},
		],
	};

	it("maps information_schema rows to live tables, columns, indexes, constraints and triggers", async () => {
		const live = await introspect({
			dialect: "mysql",
			query: mysqlCatalog(rows),
		});

		expect(live.dialect).toBe("mysql");
		expect(live.schema).toBe("billing");
		expect(live.enums).toEqual([]);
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
		expect(accountsTable?.constraints).toEqual([
			{
				name: "PRIMARY",
				kind: "primary-key",
				definition: null,
				foreignKey: null,
			},
			{
				name: "accounts_email_unique",
				kind: "unique",
				definition: null,
				foreignKey: null,
			},
			{
				name: "accounts_bio_chk",
				kind: "check",
				definition: "(`bio` <> _utf8mb4\\'\\')",
				foreignKey: null,
			},
		]);
		expect(accountsTable?.triggers).toEqual(["accounts_fk_del", ordersCascade]);
		expect(live.tables[1]?.indexes).toEqual([]);
		expect(live.tables[1]?.constraints).toEqual([
			{
				name: "orders_account_id_fk",
				kind: "foreign-key",
				definition: null,
				// The constraint says NO ACTION; the emulation trigger on the parent holds the cascade.
				foreignKey: {
					columns: ["account_id"],
					referencedTable: "accounts",
					referencedColumns: ["id"],
					onDelete: "cascade",
					onUpdate: "restrict",
				},
			},
		]);
	});

	it("reads only the connection's current database", async () => {
		const calls: { sql: string; params?: unknown[] }[] = [];
		await introspect({ dialect: "mysql", query: mysqlCatalog(rows, calls) });

		expect(calls).toHaveLength(6);
		for (const call of calls) {
			expect(call.sql).toContain("database()");
			expect(call.params ?? []).toEqual([]);
		}
	});

	it("reads enum labels holding a quote or a backslash back as the schema spells them", async () => {
		const Odd = { quote: "it's", slash: "a\\b" } as const;
		const odd = buildSchema({
			tables: {
				notes: defineTable("notes", {
					id: column.id(),
					kind: column.enumOf("kind", Odd).notNull(),
				}),
			},
		});
		const check = renderTableSQL("mysql", odd.tables[0]!).checks[0]!;
		const liveWith = (clause: string) =>
			introspect({
				dialect: "mysql",
				query: mysqlCatalog({
					columns: [
						columnRow("notes", "id", "bigint", "NO", null),
						// COLUMN_TYPE doubles a quote and escapes a backslash.
						columnRow("notes", "kind", "enum('it''s','a\\\\b')", "NO", null),
					],
					statistics: [
						{
							table_name: "notes",
							index_name: "PRIMARY",
							non_unique: 0,
							column_name: "id",
							expression: null,
						},
					],
					constraints: [
						constraintRow("notes", "PRIMARY", "PRIMARY KEY", null),
						constraintRow("notes", check.name, "CHECK", clause),
					],
					foreignKeys: [],
					triggers: [],
				}),
			});

		// How MySQL reports the CHECK the generator writes for these labels.
		const current = await liveWith("(`kind` in (0x69742773,0x615c62))");
		const planned = diffSchema({
			schema: odd,
			live: current,
			dialect: "mysql",
		});
		expect(planned.refusals).toEqual([]);
		expect(ddl(planned)).toEqual([]);

		// A quoted `'a\b'` is stored escaped and re-read under NO_BACKSLASH_ESCAPES, so it enforces `a\\b`.
		const corrupted = await liveWith(
			"(`kind` in (0x69742773,_utf8mb4\\'a\\\\\\\\b\\'))",
		);
		expect(
			ddl(diffSchema({ schema: odd, live: corrupted, dialect: "mysql" })),
		).toEqual([
			{
				sql: `alter table \`notes\` drop check \`${check.name}\`;`,
				table: "notes",
				kind: "alter",
			},
			{
				sql: `alter table \`notes\` add ${check.sql};`,
				table: "notes",
				kind: "alter",
			},
		]);
	});
});

describe("diffSchema", () => {
	it("treats the MySQL catalog types the generator produces as up to date", () => {
		const plan = diffSchema({
			schema,
			live: mysql(mysqlAccounts()),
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

	describe("the senly_tables registry", () => {
		const recorded = (dialect: "postgres" | "mysql"): PlannedStatement[] =>
			registrySQL(dialect, schema.tables).map((sql) => ({
				sql,
				table: "senly_tables",
				kind: "registry",
			}));

		it("ends a plan that changes anything by recording every declared table", () => {
			const plan = diffSchema({
				schema,
				live: postgres(
					withColumn(postgresAccounts(), "email", {
						type: "character varying(32)",
					}),
				),
				dialect: "postgres",
			});
			expect(ddl(plan)).toHaveLength(1);
			expect(plan.statements.slice(1)).toEqual(recorded("postgres"));
		});

		it("backfills a database that has no registry yet", () => {
			const plan = diffSchema({
				schema,
				live: { ...mysql(mysqlAccounts()), owners: undefined },
				dialect: "mysql",
			});
			expect(plan.refusals).toEqual([]);
			expect(plan.statements).toEqual(recorded("mysql"));
			expect(plan.upToDate).toBe(false);
		});

		it("rewrites a registry that records a declared table under another owner", () => {
			const plan = diffSchema({
				schema,
				live: {
					...postgres(postgresAccounts()),
					owners: { accounts: "plugin:billing" },
				},
				dialect: "postgres",
			});
			expect(plan.statements).toEqual(recorded("postgres"));
		});

		it("ignores registry rows for tables the schema no longer declares", () => {
			const plan = diffSchema({
				schema,
				live: {
					...postgres(postgresAccounts()),
					owners: { accounts: "app", invoices: "plugin:billing" },
				},
				dialect: "postgres",
			});
			expect(plan.upToDate).toBe(true);
		});
	});

	describe("renamed tables", () => {
		const legacy = (
			dialect: "postgres" | "mysql",
		): { live: LiveSchema; statement: string } => {
			const table = {
				...(dialect === "mysql" ? mysqlAccounts() : postgresAccounts()),
				name: "legacy_accounts",
			};
			return dialect === "mysql"
				? {
						live: mysql(table),
						statement: "RENAME TABLE `legacy_accounts` TO `accounts`;",
					}
				: {
						live: postgres(table),
						statement: 'ALTER TABLE "legacy_accounts" RENAME TO "accounts";',
					};
		};

		it.each(["postgres", "mysql"] as const)(
			"plans the %s rename first and moves the registry row last",
			(dialect) => {
				const { live, statement } = legacy(dialect);
				const withoutPair = diffSchema({ schema, live, dialect });
				expect(withoutPair.refusals[0]?.reason).toContain(
					"this looks like a rename",
				);

				const plan = diffSchema({
					schema,
					live,
					dialect,
					renames: [{ from: "legacy_accounts", to: "accounts" }],
				});
				expect(plan.refusals).toEqual([]);
				expect(plan.upToDate).toBe(false);
				expect(ddl(plan)).toEqual([
					{ sql: statement, table: "accounts", kind: "alter" },
				]);
				expect(plan.statements[0]?.sql).toBe(statement);
				expect(plan.statements.slice(1, -1)).toEqual(
					registrySQL(dialect, schema.tables).map((sql) => ({
						sql,
						table: "senly_tables",
						kind: "registry",
					})),
				);
				expect(plan.statements.at(-1)?.sql).toBe(
					dialect === "mysql"
						? "delete from `senly_tables` where `table_name` = 'legacy_accounts';"
						: `delete from "senly_tables" where "table_name" = 'legacy_accounts';`,
				);
				expect(plan.session.length).toBeGreaterThan(0);
			},
		);

		it.each(["postgres", "mysql"] as const)(
			"creates the %s table whole when a migration step retires the old one",
			(dialect) => {
				const progress = bare("account_progress", [
					(dialect === "mysql" ? mysqlAccounts() : postgresAccounts())
						.columns[0]!,
				]);
				const live = dialect === "mysql" ? mysql(progress) : postgres(progress);
				expect(diffSchema({ schema, live, dialect }).refusals).toHaveLength(1);

				const plan = diffSchema({
					schema,
					live,
					dialect,
					retiring: ["account_progress"],
				});
				expect(plan.refusals).toEqual([]);
				expect(ddl(plan).map((entry) => entry.kind)).toContain("create");
				expect(ddl(plan).every((entry) => entry.table === "accounts")).toBe(
					true,
				);
			},
		);

		it.each(["postgres", "mysql"] as const)(
			"still refuses a %s table whose object names clash with a retiring table",
			(dialect) => {
				const { live } = legacy(dialect);
				const plan = diffSchema({
					schema,
					live,
					dialect,
					retiring: ["legacy_accounts"],
				});
				expect(plan.refusals.length).toBeGreaterThan(0);
				expect(
					plan.refusals.every((refusal) =>
						refusal.reason.includes('on "legacy_accounts"'),
					),
				).toBe(true);
			},
		);

		it.each(["postgres", "mysql"] as const)(
			"rejects a %s rename of a table a migration step retires",
			(dialect) => {
				const { live } = legacy(dialect);
				expect(() =>
					diffSchema({
						schema,
						live,
						dialect,
						retiring: ["legacy_accounts"],
						renames: [{ from: "legacy_accounts", to: "accounts" }],
					}),
				).toThrow(
					new RenameError(
						"legacy_accounts",
						"accounts",
						'a migration step drops "legacy_accounts" after this plan',
					),
				);
			},
		);

		it.each(["postgres", "mysql"] as const)(
			"rejects a %s pair that matches no refused rename and names it",
			(dialect) => {
				const { live } = legacy(dialect);
				const attempt = (from: string, to: string) => () =>
					diffSchema({ schema, live, dialect, renames: [{ from, to }] });
				expect(attempt("legacy_accounts", "ghost")).toThrow(
					new RenameError(
						"legacy_accounts",
						"ghost",
						'the schema declares no table "ghost"',
					),
				);
				expect(attempt("ghost", "accounts")).toThrow(
					'The rename of "ghost" to "accounts" matches no table this migration refuses to rename: the database has no table "ghost".',
				);
			},
		);

		it("rejects a table the live database does not look like a rename of", () => {
			const live = postgres(bare("legacy_accounts", [col("id", "bigint")]));
			live.owners = {};
			expect(() =>
				diffSchema({
					schema,
					live,
					dialect: "postgres",
					renames: [{ from: "legacy_accounts", to: "accounts" }],
				}),
			).toThrow(
				'"legacy_accounts" and "accounts" have different columns and Senly never recorded "legacy_accounts"',
			);
		});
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
		expect(ddl(plan)).toEqual([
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
		expect(ddl(refused)).toEqual([]);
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
		expect(ddl(accepted).map((entry) => entry.kind)).toEqual(["alter"]);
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
			live: postgres(
				bare("accounts", [col("id", "bigint"), col("bio", "text", false)]),
			),
			dialect: "postgres",
		});
		expect(ddl(relaxed)).toEqual([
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
		expect(ddl(strict)).toEqual([]);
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
		expect(ddl(forced)).toEqual([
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
			live: mysql(
				withColumn(mysqlAccounts(), "email", {
					type: "varchar(32)",
					nullable: true,
				}),
			),
			dialect: "mysql",
			acceptDataLoss: true,
		});
		expect(ddl(plan)).toEqual([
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
			live: mysql(),
			dialect: "mysql",
		});
		const emulated = ddl(empty).find((entry) =>
			entry.sql.includes("generated always as"),
		);
		expect(emulated).toBeDefined();

		const missingKey = diffSchema({
			schema: keyed,
			live: mysql({
				...bare("notes", [
					col("id", "bigint"),
					col("slug", "varchar(64)"),
					col("archived", "tinyint(1)", false, "0"),
				]),
				...catalogObjects("mysql", keyed.tables[0]!),
			}),
			dialect: "mysql",
		});
		expect(missingKey.refusals).toEqual([]);
		expect(ddl(missingKey).map((entry) => entry.kind)).toEqual([
			"add-column",
			"add-index",
		]);
		expect(ddl(missingKey)[0]?.sql).toBe(emulated?.sql);
	});

	it("drops the MySQL generated key column of a removed partial unique index without refusing", () => {
		const lookup = buildSchema({
			tables: {
				notes: defineTable(
					"notes",
					{
						id: column.id(),
						slug: column.string("slug", { length: 64 }).notNull(),
						archived: column.boolean("archived").default(false).notNull(),
					},
					(table) => ({
						liveSlug: index("notes_live_slug_unique").on(table.slug),
					}),
				),
			},
		});
		const plan = diffSchema({
			schema: lookup,
			live: mysql({
				name: "notes",
				columns: [
					col("id", "bigint"),
					col("slug", "varchar(64)"),
					col("archived", "tinyint(1)", false, "0"),
					col("senly_notes_live_slug_unique", "int", true),
				],
				indexes: [
					{
						name: "notes_live_slug_unique",
						columns: ["slug", "senly_notes_live_slug_unique"],
						unique: true,
					},
				],
				...catalogObjects("mysql", lookup.tables[0]!),
			}),
			dialect: "mysql",
		});

		expect(plan.refusals).toEqual([]);
		expect(ddl(plan).map((entry) => entry.sql)).toEqual([
			"create index `senly_new_notes_live_slug_unique` on `notes` (`slug`);",
			"drop index `notes_live_slug_unique` on `notes`;",
			"alter table `notes` rename index `senly_new_notes_live_slug_unique` to `notes_live_slug_unique`;",
			"alter table `notes` drop column `senly_notes_live_slug_unique`;",
		]);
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
			live: mysql(),
			dialect: "mysql",
		});

		expect(plan.session).toEqual(generated.slice(0, plan.session.length));
		expect(plan.statements.map((entry) => entry.sql)).toEqual(
			generated.slice(plan.session.length),
		);
		expect(
			ddl(plan).some((entry) => entry.sql.startsWith("create trigger")),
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
		const live = postgres(
			bare("accounts", [
				col("id", "bigint"),
				col("plan", "account_plan", true),
			]),
		);
		const plan = diffSchema({
			schema: enumSchema,
			live: {
				...live,
				enums: [{ name: "account_plan", labels: ["free", "pro"] }],
			},
			dialect: "postgres",
		});
		expect(ddl(plan).map((entry) => entry.sql)).toEqual([
			expect.stringMatching(/^create table "invoices"/),
		]);

		const orphan = diffSchema({
			schema: enumSchema,
			live: {
				...postgres(),
				enums: [{ name: "account_plan", labels: ["free", "pro"] }],
			},
			dialect: "postgres",
		});
		expect(
			ddl(orphan).filter((entry) => entry.sql.startsWith("create type")),
		).toEqual([]);
	});

	describe("existing MySQL tables", () => {
		const owners = defineTable("owners", { id: column.id() });
		const petsWith = (onDelete: "cascade" | "restrict") =>
			defineTable(
				"pets",
				{ id: column.id(), ownerId: column.bigint("owner_id").notNull() },
				(table) => ({
					ownerFk: foreignKey("pets_owner_id_fk")
						.columns(table.ownerId)
						.references((schema) => schema.owners!.id!)
						.onDelete(onDelete),
				}),
			);
		const pets = petsWith("cascade");
		const related = buildSchema({ tables: { owners, pets } });
		const [ownersIR, petsIR] = related.tables;
		if (!ownersIR || !petsIR) {
			throw new Error("expected owners and pets tables");
		}
		const ownersLive = (): LiveTable => ({
			...bare("owners", [col("id", "bigint")]),
			...catalogObjects("mysql", ownersIR),
		});
		const petsLive = (): LiveTable => ({
			...bare("pets", [col("id", "bigint"), col("owner_id", "bigint")]),
			...catalogObjects("mysql", petsIR),
		});

		it("plans a foreign key and its referential triggers skipped by a partial apply", () => {
			const rendered = renderTableSQL("mysql", petsIR);
			expect(rendered.triggers).not.toEqual([]);
			const partial = diffSchema({
				schema: related,
				live: mysql(ownersLive(), {
					...petsLive(),
					constraints: [
						{
							name: "PRIMARY",
							kind: "primary-key",
							definition: null,
							foreignKey: null,
						},
					],
					triggers: [],
				}),
				dialect: "mysql",
			});
			expect(partial.refusals).toEqual([]);
			expect(ddl(partial)).toEqual(
				[...rendered.foreignKeys, ...rendered.triggers].map((entry) => ({
					sql: entry.sql,
					table: "pets",
					kind: "alter",
				})),
			);

			const done = diffSchema({
				schema: related,
				live: mysql(ownersLive(), petsLive()),
				dialect: "mysql",
			});
			expect(done.upToDate).toBe(true);
		});

		it("refuses a foreign key, with its emulation triggers, whose name another table holds", () => {
			const legacy: LiveTable = {
				...bare("legacy", [col("owner_id", "bigint")]),
				constraints: [
					{
						name: "pets_owner_id_fk",
						kind: "foreign-key",
						definition: null,
						foreignKey: {
							columns: ["owner_id"],
							referencedTable: "owners",
							referencedColumns: ["id"],
							onDelete: "no_action",
							onUpdate: "no_action",
						},
					},
				],
			};
			const plan = diffSchema({
				schema: related,
				live: mysql(
					ownersLive(),
					{
						...petsLive(),
						constraints: [
							{
								name: "PRIMARY",
								kind: "primary-key",
								definition: null,
								foreignKey: null,
							},
						],
						triggers: [],
					},
					legacy,
				),
				dialect: "mysql",
			});
			expect(ddl(plan)).toEqual([]);
			expect(plan.refusals).toEqual([
				{
					table: "pets",
					reason: `The foreign key "pets_owner_id_fk" cannot be created: "pets_owner_id_fk" already names a foreign key on "legacy", and MySQL foreign key names are unique per database. Rename the foreign key in the schema, or rename or drop the one in the database.`,
				},
			]);
		});

		it("replaces a foreign key whose action changed under the same name, dropping its emulation trigger", () => {
			const restricted = buildSchema({
				tables: { owners, pets: petsWith("restrict") },
			});
			const restrictedPets = restricted.tables[1]!;
			const cascadeTrigger = mysqlForeignKeyTriggerName(
				"pets",
				"pets_owner_id_fk",
				"delete",
			);
			// MySQL keeps the emulation trigger on the parent table.
			const live = mysql(
				{ ...ownersLive(), triggers: [cascadeTrigger] },
				{ ...petsLive(), triggers: [] },
			);

			const plan = diffSchema({ schema: restricted, live, dialect: "mysql" });
			expect(plan.refusals).toEqual([]);
			expect(ddl(plan)).toEqual([
				{
					sql: `drop trigger \`${cascadeTrigger}\`;`,
					table: "pets",
					kind: "drop",
				},
				{
					sql: "alter table `pets` drop foreign key `pets_owner_id_fk`;",
					table: "pets",
					kind: "drop",
				},
				{
					sql: renderTableSQL("mysql", restrictedPets).foreignKeys[0]?.sql,
					table: "pets",
					kind: "alter",
				},
			]);

			const replaced = diffSchema({
				schema: restricted,
				live: mysql(ownersLive(), {
					...petsLive(),
					...catalogObjects("mysql", restrictedPets),
				}),
				dialect: "mysql",
			});
			expect(replaced.upToDate).toBe(true);
		});

		it("replaces a foreign key whose referenced columns changed and reinstalls its triggers", () => {
			const keyed = buildSchema({
				tables: {
					owners: defineTable("owners", {
						id: column.id(),
						code: column.bigint("code").notNull().unique(),
					}),
					pets: defineTable(
						"pets",
						{ id: column.id(), ownerId: column.bigint("owner_id").notNull() },
						(table) => ({
							ownerFk: foreignKey("pets_owner_id_fk")
								.columns(table.ownerId)
								.references((schema) => schema.owners!.code!)
								.onDelete("cascade"),
						}),
					),
				},
			});
			const keyedOwners = keyed.tables[0]!;
			const keyedPets = keyed.tables[1]!;
			const rendered = renderTableSQL("mysql", keyedPets);
			const plan = diffSchema({
				schema: keyed,
				live: mysql(
					{
						...bare("owners", [col("id", "bigint"), col("code", "bigint")]),
						indexes: [{ name: "code", columns: ["code"], unique: true }],
						...catalogObjects("mysql", keyedOwners),
						triggers: catalogObjects("mysql", petsIR).triggers,
					},
					{ ...petsLive(), triggers: [] },
				),
				dialect: "mysql",
			});
			expect(plan.refusals).toEqual([]);
			expect(ddl(plan).map((entry) => [entry.kind, entry.sql])).toEqual([
				[
					"drop",
					`drop trigger \`${mysqlForeignKeyTriggerName("pets", "pets_owner_id_fk", "delete")}\`;`,
				],
				["drop", "alter table `pets` drop foreign key `pets_owner_id_fk`;"],
				["alter", rendered.foreignKeys[0]?.sql],
				["alter", rendered.triggers[0]?.sql],
			]);
		});

		it("refuses a required column without a default, and the checks on it", () => {
			const named = buildSchema({
				tables: {
					owners: defineTable("owners", {
						id: column.id(),
						name: column.string("name", { length: 32 }).notNull(),
					}),
				},
			});
			for (const acceptDataLoss of [false, true]) {
				const plan = diffSchema({
					schema: named,
					live: mysql(ownersLive()),
					dialect: "mysql",
					acceptDataLoss,
				});
				expect(ddl(plan)).toEqual([]);
				expect(plan.refusals).toEqual([
					{
						table: "owners",
						column: "name",
						reason: expect.any(String),
					},
				]);
			}
		});

		it("adds a nullable column with its domain check", () => {
			const named = buildSchema({
				tables: {
					owners: defineTable("owners", {
						id: column.id(),
						name: column.string("name", { length: 32 }),
					}),
				},
			});
			const check = renderTableSQL("mysql", named.tables[0]!).checks[0];
			const plan = diffSchema({
				schema: named,
				live: mysql(ownersLive()),
				dialect: "mysql",
			});
			expect(plan.refusals).toEqual([]);
			expect(ddl(plan)).toEqual([
				{
					sql: "alter table `owners` add column `name` varchar(32) character set utf8mb4 collate utf8mb4_0900_bin;",
					table: "owners",
					kind: "add-column",
				},
				{
					sql: `alter table \`owners\` add ${check?.sql};`,
					table: "owners",
					kind: "alter",
				},
			]);
		});

		it("drops live columns whose names Senly would reject", () => {
			const plan = diffSchema({
				schema: related,
				live: mysql(
					{
						...ownersLive(),
						columns: [
							col("id", "bigint"),
							col("order", "text", true),
							col("_legacy`id", "int", true),
						],
					},
					petsLive(),
				),
				dialect: "mysql",
				acceptDataLoss: true,
			});
			expect(plan.refusals).toEqual([]);
			expect(ddl(plan)).toEqual([
				{
					sql: "alter table `owners` drop column `order`;",
					table: "owners",
					kind: "drop",
				},
				{
					sql: "alter table `owners` drop column `_legacy``id`;",
					table: "owners",
					kind: "drop",
				},
			]);
		});

		it("leaves a live column a migration step retires for that step to drop", () => {
			const live = mysql(
				{
					...ownersLive(),
					columns: [col("id", "bigint"), col("legacy_total", "bigint", true)],
				},
				petsLive(),
			);
			expect(
				diffSchema({ schema: related, live, dialect: "mysql" }).refusals,
			).toHaveLength(1);

			const plan = diffSchema({
				schema: related,
				live,
				dialect: "mysql",
				retiringColumns: [{ table: "owners", column: "legacy_total" }],
			});
			expect(plan.refusals).toEqual([]);
			expect(ddl(plan)).toEqual([]);
		});

		it("plans a changed default with one modify statement", () => {
			const plan = diffSchema({
				schema,
				live: mysql(withColumn(mysqlAccounts(), "logins", { default: "5" })),
				dialect: "mysql",
			});
			expect(plan.refusals).toEqual([]);
			expect(ddl(plan)).toEqual([
				{
					sql: "alter table `accounts` modify column `logins` integer not null default 0;",
					table: "accounts",
					kind: "alter",
				},
			]);
		});

		describe("enum labels", () => {
			const Status = {
				active: "active",
				canceled: "canceled",
				paused: "paused",
			} as const;
			const subscriptions = buildSchema({
				tables: {
					subscriptions: defineTable("subscriptions", {
						id: column.id(),
						status: column.enumOf("status", Status).notNull(),
					}),
				},
			});
			const subscriptionsIR = subscriptions.tables[0]!;
			const enumCheck = renderTableSQL("mysql", subscriptionsIR).checks[0]!;
			// How MySQL 8 spells the CHECK it was given for the two original labels.
			const staleClause =
				"(`status` in (_utf8mb4\\'active\\',_utf8mb4\\'canceled\\'))";
			const live = (type: string, clause: string): LiveTable => ({
				...bare("subscriptions", [col("id", "bigint"), col("status", type)]),
				indexes: [{ name: "PRIMARY", columns: ["id"], unique: true }],
				constraints: [
					{
						name: "PRIMARY",
						kind: "primary-key",
						definition: null,
						foreignKey: null,
					},
					{
						name: enumCheck.name,
						kind: "check",
						definition: clause,
						foreignKey: null,
					},
				],
			});
			const dropCheck = {
				sql: `alter table \`subscriptions\` drop check \`${enumCheck.name}\`;`,
				table: "subscriptions",
				kind: "alter",
			};
			const addCheck = {
				sql: `alter table \`subscriptions\` add ${enumCheck.sql};`,
				table: "subscriptions",
				kind: "alter",
			};

			it("replaces the enum check around the modify when labels are appended", () => {
				const plan = diffSchema({
					schema: subscriptions,
					live: mysql(live("enum('active','canceled')", staleClause)),
					dialect: "mysql",
				});
				expect(plan.refusals).toEqual([]);
				expect(ddl(plan)).toEqual([
					dropCheck,
					{
						sql: "alter table `subscriptions` modify column `status` enum('active', 'canceled', 'paused') not null;",
						table: "subscriptions",
						kind: "alter",
					},
					addCheck,
				]);
			});

			it("replaces a stale enum check left by a partial apply", () => {
				const type = "enum('active','canceled','paused')";
				const plan = diffSchema({
					schema: subscriptions,
					live: mysql(live(type, staleClause)),
					dialect: "mysql",
				});
				expect(plan.refusals).toEqual([]);
				expect(ddl(plan)).toEqual([dropCheck, addCheck]);

				const current = diffSchema({
					schema: subscriptions,
					live: mysql(
						live(
							type,
							"(`status` in (_utf8mb4\\'active\\',_utf8mb4\\'canceled\\',_utf8mb4\\'paused\\'))",
						),
					),
					dialect: "mysql",
				});
				expect(current.upToDate).toBe(true);
			});

			it("keeps the enum check while a label removal is refused", () => {
				const plan = diffSchema({
					schema: subscriptions,
					live: mysql(
						live(
							"enum('active','canceled','paused','trial')",
							"(`status` in (_utf8mb4\\'active\\',_utf8mb4\\'canceled\\',_utf8mb4\\'paused\\',_utf8mb4\\'trial\\'))",
						),
					),
					dialect: "mysql",
				});
				expect(ddl(plan)).toEqual([]);
				expect(plan.refusals).toEqual([
					expect.objectContaining({ table: "subscriptions", column: "status" }),
				]);
			});
		});

		describe("class-run pattern checks", () => {
			const codes = buildSchema({
				tables: {
					codes: defineTable(
						"codes",
						{
							id: column.id(),
							code: column.string("code", { length: 8 }).notNull(),
						},
						(table) => [
							check("codes_format", table.code.matches("^[A-Z]{2}[0-9]{1,3}$")),
						],
					),
				},
			});
			const codesIR = codes.tables[0]!;
			const live = (clause: string): LiveTable => {
				const objects = catalogObjects("mysql", codesIR);
				return {
					...bare("codes", [col("id", "bigint"), col("code", "varchar(8)")]),
					indexes: [{ name: "PRIMARY", columns: ["id"], unique: true }],
					triggers: objects.triggers,
					constraints: objects.constraints.map((entry) =>
						entry.name === "codes_format"
							? { ...entry, definition: clause }
							: entry,
					),
				};
			};

			it("reads MySQL's catalog spelling of the end-of-text lookahead back as the generated check", () => {
				const plan = diffSchema({
					schema: codes,
					live: mysql(
						live(
							"regexp_like(`code`,_utf8mb4\\'^[A-Z]{2}[0-9]{1,3}(?!(?s:.))\\',_utf8mb4\\'c\\')",
						),
					),
					dialect: "mysql",
				});
				expect(plan.refusals).toEqual([]);
				expect(ddl(plan)).toEqual([]);
			});

			it("replaces a check whose class run changed", () => {
				const plan = diffSchema({
					schema: codes,
					live: mysql(
						live(
							"regexp_like(`code`,_utf8mb4\\'^[A-Z]{3}[0-9]{1,3}(?!(?s:.))\\',_utf8mb4\\'c\\')",
						),
					),
					dialect: "mysql",
				});
				expect(ddl(plan).map((entry) => entry.sql)).toEqual([
					"alter table `codes` drop check `codes_format`;",
					"alter table `codes` add constraint `codes_format` check (regexp_like(`code`, '^[A-Z]{2}[0-9]{1,3}(?!(?s:.))', 'c'));",
				]);
			});
		});

		it("plans a unique added to an existing column", () => {
			const unique = buildSchema({
				tables: {
					owners,
					pets: defineTable(
						"pets",
						{
							id: column.id(),
							ownerId: column.bigint("owner_id").notNull().unique(),
						},
						(table) => ({
							ownerFk: foreignKey("pets_owner_id_fk")
								.columns(table.ownerId)
								.references((schema) => schema.owners!.id!)
								.onDelete("cascade"),
						}),
					),
				},
			});
			const plan = diffSchema({
				schema: unique,
				live: mysql(ownersLive(), petsLive()),
				dialect: "mysql",
			});
			expect(plan.refusals).toEqual([]);
			expect(ddl(plan)).toEqual([
				{
					sql: "create unique index `owner_id` on `pets` (`owner_id`);",
					table: "pets",
					kind: "add-index",
				},
			]);

			const present = diffSchema({
				schema: unique,
				live: mysql(ownersLive(), {
					...petsLive(),
					indexes: [{ name: "owner_id", columns: ["owner_id"], unique: true }],
				}),
				dialect: "mysql",
			});
			expect(present.upToDate).toBe(true);
		});

		it("builds a stricter unique key before dropping the old one", () => {
			const plan = diffSchema({
				schema,
				live: mysql({
					...mysqlAccounts(),
					indexes: [
						{ name: "PRIMARY", columns: ["id"], unique: true },
						{
							name: "accounts_email_unique",
							columns: ["email", "bio"],
							unique: true,
						},
						{
							name: "accounts_created_idx",
							columns: ["created_at"],
							unique: false,
						},
					],
				}),
				dialect: "mysql",
				acceptDataLoss: true,
			});
			expect(plan.refusals).toEqual([]);
			// MySQL commits each DDL statement, so a failed build must leave the old key in place.
			expect(ddl(plan)).toEqual([
				{
					sql: "create unique index `senly_new_accounts_email_unique` on `accounts` (`email`);",
					table: "accounts",
					kind: "add-index",
				},
				{
					sql: "drop index `accounts_email_unique` on `accounts`;",
					table: "accounts",
					kind: "drop",
				},
				{
					sql: "alter table `accounts` rename index `senly_new_accounts_email_unique` to `accounts_email_unique`;",
					table: "accounts",
					kind: "alter",
				},
			]);
		});
	});

	describe("existing PostgreSQL tables", () => {
		it("plans set default and drop default for changed defaults", () => {
			const live = postgres(
				withColumn(
					withColumn(postgresAccounts(), "logins", { default: "7" }),
					"bio",
					{ default: "'hello'::text" },
				),
			);
			const plan = diffSchema({ schema, live, dialect: "postgres" });
			expect(plan.refusals).toEqual([]);
			expect(ddl(plan)).toEqual([
				{
					sql: `alter table "accounts" alter column "bio" drop default;`,
					table: "accounts",
					kind: "alter",
				},
				{
					sql: `alter table "accounts" alter column "logins" set default 0;`,
					table: "accounts",
					kind: "alter",
				},
			]);
		});

		it("reports a default it cannot compare instead of calling it up to date", () => {
			const live = postgres(
				withColumn(postgresAccounts(), "birthday", {
					default: "(CURRENT_DATE + '1 day'::interval)",
				}),
			);
			const plan = diffSchema({ schema, live, dialect: "postgres" });
			expect(plan.upToDate).toBe(false);
			expect(ddl(plan)).toEqual([]);
			expect(plan.refusals).toEqual([
				expect.objectContaining({ table: "accounts", column: "birthday" }),
			]);
		});

		it("refuses a unique key that narrows unless data loss is accepted", () => {
			const live = postgres({
				...postgresAccounts(),
				indexes: [
					{ name: "accounts_pkey", columns: ["id"], unique: true },
					{
						name: "accounts_email_unique",
						columns: ["email", "bio"],
						unique: true,
					},
					{
						name: "accounts_created_idx",
						columns: ["created_at"],
						unique: false,
					},
				],
			});
			const refused = diffSchema({ schema, live, dialect: "postgres" });
			expect(ddl(refused)).toEqual([]);
			expect(refused.refusals).toEqual([
				expect.objectContaining({ table: "accounts" }),
			]);

			const accepted = diffSchema({
				schema,
				live,
				dialect: "postgres",
				acceptDataLoss: true,
			});
			expect(accepted.refusals).toEqual([]);
			expect(ddl(accepted)).toEqual([
				{
					sql: `drop index "accounts_email_unique";`,
					table: "accounts",
					kind: "drop",
				},
				{
					sql: `create unique index "accounts_email_unique" on "accounts" ("email");`,
					table: "accounts",
					kind: "add-index",
				},
			]);
		});

		it("plans an appended enum label and refuses a removed one", () => {
			const appended = diffSchema({
				schema,
				live: {
					...postgres(postgresAccounts()),
					enums: [{ name: "plan_enum", labels: ["free"] }],
				},
				dialect: "postgres",
			});
			expect(ddl(appended)).toEqual([
				{
					sql: `alter type "plan_enum" add value 'pro' after 'free';`,
					table: "accounts",
					kind: "alter",
				},
			]);

			const removed = diffSchema({
				schema,
				live: {
					...postgres(postgresAccounts()),
					enums: [{ name: "plan_enum", labels: ["free", "trial", "pro"] }],
				},
				dialect: "postgres",
				acceptDataLoss: true,
			});
			expect(ddl(removed)).toEqual([]);
			expect(removed.refusals).toEqual([
				{ table: "accounts", reason: expect.stringContaining("trial") },
			]);
		});
	});

	it("words each refusal as a sentence that leaves the table and column to the caller", () => {
		const drifted = diffSchema({
			schema,
			live: {
				...postgres({
					...withColumn(
						withColumn(postgresAccounts(), "email", {
							type: "character varying(128)",
							nullable: true,
						}),
						"birthday",
						{ default: "(CURRENT_DATE + '1 day'::interval)" },
					),
					indexes: [
						{
							name: "accounts_email_unique",
							columns: ["email", "bio"],
							unique: true,
						},
					],
				}),
				enums: [{ name: "plan_enum", labels: ["free", "trial", "pro"] }],
			},
			dialect: "postgres",
		});
		const columnDrift = diffSchema({
			schema: buildSchema({
				tables: {
					accounts: defineTable("accounts", {
						id: column.id(),
						nickname: column.string("nickname", { length: 8 }).notNull(),
					}),
				},
			}),
			live: postgres(
				bare("accounts", [col("id", "bigint"), col("legacy", "text", true)]),
			),
			dialect: "postgres",
		});
		const refusals = [...drifted.refusals, ...columnDrift.refusals];

		// Retype, tighten, unmatched default, stricter key, enum labels, required column, live-only column.
		expect(refusals).toHaveLength(7);
		for (const refusal of refusals) {
			expect(refusal.reason).toMatch(/^[A-Z].*\.$/s);
			expect(refusal.reason).not.toContain(`"${refusal.table}"`);
			expect(refusal.reason).not.toContain(
				`${refusal.table}.${refusal.column}`,
			);
		}
	});
});

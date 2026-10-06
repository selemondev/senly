import { describe, expect, it } from "vitest";

import { column } from "@/builder/column";
import { foreignKey, index, unique } from "@/builder/constraints";
import { defineTable } from "@/builder/table";
import { buildSchema } from "@/engine/compiler";
import { diffSchema } from "@/engine/diff/plan";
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
	const named = (kind: LiveConstraint["kind"]) => (entry: { name: string }) =>
		({ name: entry.name, kind, definition: null }) satisfies LiveConstraint;
	return {
		constraints: [
			{
				name: dialect === "postgres" ? `${table.name}_pkey` : "PRIMARY",
				kind: "primary-key",
				definition: null,
			},
			...rendered.checks.map((entry) => ({
				name: entry.name,
				kind: "check" as const,
				definition: / check \((.*)\)$/s.exec(entry.sql)?.[1] ?? null,
			})),
			...rendered.foreignKeys.map(named("foreign-key")),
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

const postgres = (...tables: LiveTable[]): LiveSchema => ({
	dialect: "postgres",
	schema: "public",
	tables,
	enums: [{ name: "plan_enum", labels: ["free", "pro"] }],
});

const mysql = (...tables: LiveTable[]): LiveSchema => ({
	dialect: "mysql",
	schema: "billing",
	tables,
	enums: [],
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
	const constraintRows = [
		["accounts", "PRIMARY", "PRIMARY KEY", null],
		["accounts", "accounts_email_unique", "UNIQUE", null],
		["accounts", "accounts_bio_chk", "CHECK", "(`bio` <> _utf8mb4\\'\\')"],
		["orders", "orders_account_id_fk", "FOREIGN KEY", null],
	].map(([table, name, type, clause]) => ({
		TABLE_NAME: table,
		CONSTRAINT_NAME: name,
		CONSTRAINT_TYPE: type,
		CHECK_CLAUSE: clause,
	}));
	const triggerRows = [
		{ TABLE_NAME: "accounts", TRIGGER_NAME: "accounts_fk_del" },
	];

	const fakeQuery =
		(calls: { sql: string; params?: unknown[] }[]): QueryFn =>
		async (sql, params) => {
			calls.push({ sql, params });
			if (/^select database\(\)/i.test(sql)) {
				return { rows: [{ name: "billing" }] };
			}
			if (/information_schema\.columns/i.test(sql)) return { rows: columnRows };
			if (/information_schema\.statistics/i.test(sql)) {
				return { rows: statisticsRows };
			}
			if (/information_schema\.table_constraints/i.test(sql)) {
				return { rows: constraintRows };
			}
			if (/information_schema\.triggers/i.test(sql)) {
				return { rows: triggerRows };
			}
			throw new Error(`unexpected query: ${sql}`);
		};

	it("maps information_schema rows to live tables, columns, indexes, constraints and triggers", async () => {
		const calls: { sql: string; params?: unknown[] }[] = [];
		const live = await introspect({
			dialect: "mysql",
			query: fakeQuery(calls),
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
			{ name: "PRIMARY", kind: "primary-key", definition: null },
			{ name: "accounts_email_unique", kind: "unique", definition: null },
			{
				name: "accounts_bio_chk",
				kind: "check",
				definition: "(`bio` <> _utf8mb4\\'\\')",
			},
		]);
		expect(accountsTable?.triggers).toEqual(["accounts_fk_del"]);
		expect(live.tables[1]?.indexes).toEqual([]);
		expect(live.tables[1]?.constraints).toEqual([
			{ name: "orders_account_id_fk", kind: "foreign-key", definition: null },
		]);
	});

	it("reads only the connection's current database", async () => {
		const calls: { sql: string; params?: unknown[] }[] = [];
		await introspect({ dialect: "mysql", query: fakeQuery(calls) });

		expect(calls).toHaveLength(5);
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
			live: postgres(
				bare("accounts", [col("id", "bigint"), col("bio", "text", false)]),
			),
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
			live: mysql(
				withColumn(mysqlAccounts(), "email", {
					type: "varchar(32)",
					nullable: true,
				}),
			),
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
			live: mysql(),
			dialect: "mysql",
		});
		const emulated = empty.statements.find((entry) =>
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
			live: mysql(),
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
		expect(plan.statements.map((entry) => entry.sql)).toEqual([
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
			orphan.statements.filter((entry) => entry.sql.startsWith("create type")),
		).toEqual([]);
	});

	describe("existing MySQL tables", () => {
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
		const related = buildSchema({ tables: { owners, pets } });
		const [ownersIR, petsIR] = related.tables as [TableIR, TableIR];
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
						{ name: "PRIMARY", kind: "primary-key", definition: null },
					],
					triggers: [],
				}),
				dialect: "mysql",
			});
			expect(partial.refusals).toEqual([]);
			expect(partial.statements).toEqual(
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
				expect(plan.statements).toEqual([]);
				expect(plan.refusals).toEqual([
					{
						table: "owners",
						column: "name",
						reason:
							"adds a required column without a default; give it a default or make it nullable first",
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
			expect(plan.statements).toEqual([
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
			expect(plan.statements).toEqual([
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

		it("plans a changed default with one modify statement", () => {
			const plan = diffSchema({
				schema,
				live: mysql(withColumn(mysqlAccounts(), "logins", { default: "5" })),
				dialect: "mysql",
			});
			expect(plan.refusals).toEqual([]);
			expect(plan.statements).toEqual([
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
					{ name: "PRIMARY", kind: "primary-key", definition: null },
					{ name: enumCheck.name, kind: "check", definition: clause },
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
				expect(plan.statements).toEqual([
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
				expect(plan.statements).toEqual([dropCheck, addCheck]);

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
				expect(plan.statements).toEqual([]);
				expect(plan.refusals).toEqual([
					expect.objectContaining({ table: "subscriptions", column: "status" }),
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
			expect(plan.statements).toEqual([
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
			expect(plan.statements).toEqual([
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
			expect(plan.statements).toEqual([]);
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
			expect(refused.statements).toEqual([]);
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
			expect(accepted.statements).toEqual([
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
			expect(appended.statements).toEqual([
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
			expect(removed.statements).toEqual([]);
			expect(removed.refusals).toEqual([
				{ table: "accounts", reason: expect.stringContaining("trial") },
			]);
		});
	});
});

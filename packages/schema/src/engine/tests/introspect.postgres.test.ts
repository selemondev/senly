import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { column } from "@/builder/column";
import { foreignKey, immutable, index, unique } from "@/builder/constraints";
import { defineTable } from "@/builder/table";
import { buildSchema } from "@/engine/compiler";
import { diffSchema } from "@/engine/diff/plan";
import type { MigrationPlan } from "@/engine/diff/plan";
import { generateSQL } from "@/engine/generators/sql";
import { generateTriggers } from "@/engine/generators/triggers";
import type { QueryFn } from "@/engine/introspect/index";
import { introspect } from "@/engine/introspect/index";

const SubscriptionStatus = { active: "active", canceled: "canceled" } as const;

const customerColumns = () => ({
	id: column.uuid("id").primaryKey(),
	email: column.string("email", { length: 255 }).notNull(),
	name: column.string("name", { length: 120 }),
	createdAt: column.timestamptz("created_at").defaultNow().notNull(),
});

const customers = defineTable("customers", customerColumns(), (table) => ({
	emailUnique: unique("customers_email_unique").on(table.email),
}));

const subscriptionColumns = (status: Record<string, string>) => ({
	id: column.id(),
	customerId: column.uuid("customer_id").notNull(),
	status: column
		.enumOf("status", status, { enumName: "subscription_status" })
		.notNull(),
	amount: column.decimal("amount", { precision: 12, scale: 2 }).notNull(),
	quantity: column.integer("quantity").default(1).notNull(),
	seats: column.bigint("seats"),
	active: column.boolean("active").default(true).notNull(),
	metadata: column.json("metadata"),
	startsOn: column.date("starts_on"),
	endedAt: column.timestamp("ended_at"),
});

const subscriptionsWith = (
	status: Record<string, string>,
	onDelete: "cascade" | "restrict" = "cascade",
	parent: "customers" | "accounts" = "customers",
) =>
	defineTable("subscriptions", subscriptionColumns(status), (table) => ({
		customerIdx: index("subscriptions_customer_idx").on(table.customerId),
		customerFk: foreignKey("subscriptions_customer_id_fk")
			.columns(table.customerId)
			.references((schema) => schema[parent]!.id!)
			.onDelete(onDelete),
	}));

const subscriptions = subscriptionsWith(SubscriptionStatus);

const ledgerEntries = defineTable(
	"ledger_entries",
	{
		id: column.uuid("id").primaryKey(),
		amount: column.integer("amount").notNull(),
	},
	() => ({ guard: immutable() }),
);

const schema = buildSchema({
	tables: { customers, subscriptions, ledgerEntries },
});

const withSubscriptionStatus = (status: Record<string, string>) =>
	buildSchema({
		tables: {
			customers,
			subscriptions: subscriptionsWith(status),
			ledgerEntries,
		},
	});

let db: PGlite;
let query: QueryFn;

// One WASM instance for the file: starting PGlite takes seconds, resetting the schema does not.
beforeAll(async () => {
	db = new PGlite();
	query = (sql, params) => db.query(sql, params);
	await db.waitReady;
}, 60_000);

beforeEach(async () => {
	await db.exec("drop schema public cascade; create schema public;");
});

afterAll(async () => {
	await db.close();
});

const plan = async (
	acceptDataLoss?: boolean,
	target: unknown = schema,
): Promise<MigrationPlan> =>
	diffSchema({
		schema: target,
		live: await introspect({ dialect: "postgres", query }),
		dialect: "postgres",
		acceptDataLoss,
	});

const apply = async (migration: MigrationPlan): Promise<void> => {
	for (const statement of [
		...migration.session,
		...migration.statements.map((entry) => entry.sql),
	]) {
		await db.exec(statement);
	}
};

const tableNames = async (): Promise<string[]> =>
	(
		await db.query<{ name: string }>(
			"select table_name as name from information_schema.tables where table_schema = current_schema() and table_type = 'BASE TABLE' order by table_name",
		)
	).rows.map((row) => row.name);

describe(
	"introspect + diffSchema against PostgreSQL",
	{ timeout: 30_000 },
	() => {
		it("creates every table in generateSQL order on an empty database, then reports up to date", async () => {
			const first = await plan();
			const generated = generateSQL({ dialect: "postgres", schema }).sql;
			const triggers = generateTriggers({ dialect: "postgres", schema }).sql;
			const session = first.session.length;

			expect(first.upToDate).toBe(false);
			expect(first.refusals).toEqual([]);
			expect(first.session).toEqual(generated.slice(0, session));
			expect(first.statements.map((entry) => entry.sql)).toEqual([
				...generated.slice(session),
				// Mutation-guard DDL follows the header comment and the session statements.
				...triggers.slice(1 + session),
			]);
			expect(new Set(first.statements.map((entry) => entry.kind))).toEqual(
				new Set(["create"]),
			);

			await apply(first);
			const second = await plan();
			expect(second).toEqual({
				statements: [],
				refusals: [],
				session: [],
				upToDate: true,
			});
		});

		it("reads columns and indexes from the live catalog", async () => {
			await apply(await plan());
			const live = await introspect({ dialect: "postgres", query });
			const table = live.tables.find((entry) => entry.name === "subscriptions");

			expect(live.dialect).toBe("postgres");
			expect(table?.columns.map((entry) => [entry.name, entry.type])).toEqual([
				["id", "bigint"],
				["customer_id", "uuid"],
				["status", "subscription_status"],
				["amount", "numeric(12,2)"],
				["quantity", "integer"],
				["seats", "bigint"],
				["active", "boolean"],
				["metadata", "jsonb"],
				["starts_on", "date"],
				["ended_at", "timestamp(6) without time zone"],
			]);
			expect(table?.columns.find((entry) => entry.name === "seats")).toEqual({
				name: "seats",
				type: "bigint",
				nullable: true,
				default: null,
			});
			expect(
				table?.columns.find((entry) => entry.name === "quantity"),
			).toMatchObject({ nullable: false, default: "1" });
			expect(table?.indexes).toContainEqual({
				name: "subscriptions_customer_idx",
				columns: ["customer_id"],
				unique: false,
			});
			expect(
				live.tables.find((entry) => entry.name === "customers")?.indexes,
			).toContainEqual({
				name: "customers_email_unique",
				columns: ["email"],
				unique: true,
			});
		});

		it("plans exactly one add-column when the live table lacks a column", async () => {
			await apply(await plan());
			await db.exec(`alter table "subscriptions" drop column "seats";`);

			const migration = await plan();
			expect(migration.refusals).toEqual([]);
			expect(migration.statements).toEqual([
				{
					sql: `alter table "subscriptions" add column "seats" bigint;`,
					table: "subscriptions",
					kind: "add-column",
				},
			]);

			await apply(migration);
			expect((await plan()).upToDate).toBe(true);
		});

		it("plans add-index when the live table lacks an index", async () => {
			await apply(await plan());
			await db.exec(`drop index "subscriptions_customer_idx";`);

			const migration = await plan();
			expect(migration.statements).toEqual([
				{
					sql: `create index "subscriptions_customer_idx" on "subscriptions" ("customer_id");`,
					table: "subscriptions",
					kind: "add-index",
				},
			]);
		});

		it("refuses to drop a live-only column unless data loss is accepted", async () => {
			await apply(await plan());
			await db.exec(`alter table "customers" add column "nickname" text;`);

			const refused = await plan();
			expect(refused.upToDate).toBe(false);
			expect(refused.statements).toEqual([]);
			expect(refused.refusals).toHaveLength(1);
			expect(refused.refusals[0]).toMatchObject({
				table: "customers",
				column: "nickname",
			});

			const accepted = await plan(true);
			expect(accepted.refusals).toEqual([]);
			expect(accepted.statements).toEqual([
				{
					sql: `alter table "customers" drop column "nickname";`,
					table: "customers",
					kind: "drop",
				},
			]);

			await apply(accepted);
			expect((await plan()).upToDate).toBe(true);
		});

		it("ignores tables the schema does not declare", async () => {
			await apply(await plan());
			await db.exec(`create table "app_notes" ("id" integer primary key);`);

			expect((await plan()).upToDate).toBe(true);
		});

		it("records the connection's current schema", async () => {
			const live = await introspect({ dialect: "postgres", query });
			expect(live.schema).toBe("public");
		});

		it("plans a skipped foreign key once its table exists", async () => {
			const first = await plan();
			await apply({
				...first,
				statements: first.statements.filter(
					(entry) => !entry.sql.includes("subscriptions_customer_id_fk"),
				),
			});

			const second = await plan();
			expect(second.refusals).toEqual([]);
			expect(second.statements).toEqual([
				{
					sql: expect.stringMatching(
						/^alter table "subscriptions" add constraint "subscriptions_customer_id_fk" foreign key/,
					),
					table: "subscriptions",
					kind: "alter",
				},
			]);

			await apply(second);
			expect((await plan()).upToDate).toBe(true);
		});

		it("reinstalls a missing domain check and mutation guard on an existing table", async () => {
			await apply(await plan());
			const live = await introspect({ dialect: "postgres", query });
			const ledger = live.tables.find(
				(entry) => entry.name === "ledger_entries",
			);
			const check = live.tables
				.find((entry) => entry.name === "subscriptions")
				?.constraints.find((entry) => entry.kind === "check");
			const trigger = ledger?.triggers[0];
			expect(check).toBeDefined();
			expect(trigger).toBeDefined();
			await db.exec(
				`alter table "subscriptions" drop constraint "${check?.name}"; drop trigger "${trigger}" on "ledger_entries";`,
			);

			const migration = await plan();
			expect(migration.refusals).toEqual([]);
			expect(migration.statements).toContainEqual({
				sql: expect.stringContaining(
					`alter table "subscriptions" add constraint "${check?.name}" check`,
				),
				table: "subscriptions",
				kind: "alter",
			});
			expect(
				migration.statements.some(
					(entry) =>
						entry.table === "ledger_entries" && entry.sql.includes(trigger!),
				),
			).toBe(true);

			await apply(migration);
			expect((await plan()).upToDate).toBe(true);
		});

		it("appends a new enum label and refuses removed or reordered ones", async () => {
			await apply(await plan());
			const appended = await plan(
				false,
				withSubscriptionStatus({ ...SubscriptionStatus, paused: "paused" }),
			);
			expect(appended.refusals).toEqual([]);
			expect(appended.statements).toEqual([
				{
					sql: `alter type "subscription_status" add value 'paused' after 'canceled';`,
					table: "subscriptions",
					kind: "alter",
				},
			]);
			await apply(appended);
			const labels = await db.query<{ label: string }>(
				"select enumlabel as label from pg_enum order by enumsortorder",
			);
			expect(labels.rows.map((row) => row.label)).toEqual([
				"active",
				"canceled",
				"paused",
			]);

			const rejectedStatuses: Record<string, string>[] = [
				{ active: "active", canceled: "canceled" },
				{ canceled: "canceled", active: "active", paused: "paused" },
			];
			for (const status of rejectedStatuses) {
				const refused = await plan(true, withSubscriptionStatus(status));
				expect(refused.statements).toEqual([]);
				expect(refused.refusals).toEqual([
					{
						table: "subscriptions",
						reason: expect.stringContaining(`"subscription_status"`),
					},
				]);
			}
		});

		it("does not re-create an enum type no column uses", async () => {
			await db.exec(
				`create type "subscription_status" as enum ('active', 'canceled');`,
			);

			const migration = await plan();
			expect(
				migration.statements.filter((entry) =>
					entry.sql.startsWith("create type"),
				),
			).toEqual([]);
			await apply(migration);
			expect((await plan()).upToDate).toBe(true);
		});

		it("drops a live column whose name is a reserved word", async () => {
			await apply(await plan());
			await db.exec(`alter table "customers" add column "order" text;`);

			const accepted = await plan(true);
			expect(accepted.refusals).toEqual([]);
			expect(accepted.statements).toEqual([
				{
					sql: `alter table "customers" drop column "order";`,
					table: "customers",
					kind: "drop",
				},
			]);
			await apply(accepted);
			expect((await plan()).upToDate).toBe(true);
		});

		it("refuses a required column without a default, and everything keyed on it", async () => {
			await apply(await plan());
			const nicknamed = buildSchema({
				tables: {
					customers: defineTable(
						"customers",
						{
							...customerColumns(),
							nickname: column.string("nickname", { length: 64 }).notNull(),
						},
						(table) => ({
							emailUnique: unique("customers_email_unique").on(table.email),
							nicknameIdx: index("customers_nickname_idx").on(table.nickname),
						}),
					),
					subscriptions,
					ledgerEntries,
				},
			});

			for (const acceptDataLoss of [false, true]) {
				const refused = await plan(acceptDataLoss, nicknamed);
				expect(refused.statements).toEqual([]);
				expect(refused.refusals).toEqual([
					{
						table: "customers",
						column: "nickname",
						reason: expect.any(String),
					},
				]);
			}
		});

		it("plans changed and removed column defaults", async () => {
			await apply(await plan());
			await db.exec(
				`alter table "subscriptions" alter column "quantity" set default 5; alter table "subscriptions" alter column "seats" set default 9;`,
			);

			const migration = await plan();
			expect(migration.refusals).toEqual([]);
			expect(migration.statements).toEqual([
				{
					sql: `alter table "subscriptions" alter column "quantity" set default 1;`,
					table: "subscriptions",
					kind: "alter",
				},
				{
					sql: `alter table "subscriptions" alter column "seats" drop default;`,
					table: "subscriptions",
					kind: "alter",
				},
			]);
			await apply(migration);
			expect((await plan()).upToDate).toBe(true);
		});

		it("plans a unique added to an existing column", async () => {
			await apply(await plan());
			const uniqueName = buildSchema({
				tables: {
					customers: defineTable(
						"customers",
						{
							...customerColumns(),
							name: column.string("name", { length: 120 }).unique(),
						},
						(table) => ({
							emailUnique: unique("customers_email_unique").on(table.email),
						}),
					),
					subscriptions,
					ledgerEntries,
				},
			});

			const migration = await plan(false, uniqueName);
			expect(migration.refusals).toEqual([]);
			expect(migration.statements).toEqual([
				{
					sql: `alter table "customers" add constraint "customers_name_key" unique ("name");`,
					table: "customers",
					kind: "add-index",
				},
			]);
			await apply(migration);
			expect((await plan(false, uniqueName)).upToDate).toBe(true);
		});

		it("rebuilds an index whose key columns changed", async () => {
			await apply(await plan());
			await db.exec(
				`drop index "subscriptions_customer_idx"; create index "subscriptions_customer_idx" on "subscriptions" ("status");`,
			);

			const migration = await plan();
			expect(migration.refusals).toEqual([]);
			expect(migration.statements).toEqual([
				{
					sql: `drop index "subscriptions_customer_idx";`,
					table: "subscriptions",
					kind: "drop",
				},
				{
					sql: `create index "subscriptions_customer_idx" on "subscriptions" ("customer_id");`,
					table: "subscriptions",
					kind: "add-index",
				},
			]);
			await apply(migration);
			expect((await plan()).upToDate).toBe(true);
		});

		it("replaces a foreign key whose action changed under the same name", async () => {
			await apply(await plan());
			const restricted = buildSchema({
				tables: {
					customers,
					subscriptions: subscriptionsWith(SubscriptionStatus, "restrict"),
					ledgerEntries,
				},
			});

			const migration = await plan(false, restricted);
			expect(migration.refusals).toEqual([]);
			expect(migration.statements).toEqual([
				{
					sql: `alter table "subscriptions" drop constraint "subscriptions_customer_id_fk";`,
					table: "subscriptions",
					kind: "drop",
				},
				{
					sql: `alter table "subscriptions" add constraint "subscriptions_customer_id_fk" foreign key ("customer_id") references "customers" ("id") on delete restrict;`,
					table: "subscriptions",
					kind: "alter",
				},
			]);
			await apply(migration);
			const action = await db.query<{ action: string }>(
				"select confdeltype::text as action from pg_constraint where conname = 'subscriptions_customer_id_fk'",
			);
			expect(action.rows).toEqual([{ action: "r" }]);
			expect((await plan(false, restricted)).upToDate).toBe(true);
		});

		describe("a table renamed in the schema but not in the database", () => {
			const customerId = "00000000-0000-4000-8000-000000000001";
			const seed = async (): Promise<void> => {
				await apply(await plan());
				await db.exec(
					`insert into "customers" ("id", "email") values ('${customerId}', 'a@example.com'); insert into "subscriptions" ("customer_id", "status", "amount") values ('${customerId}', 'active', 10);`,
				);
			};
			const renamedTo = (emailKey: string) =>
				buildSchema({
					tables: {
						accounts: defineTable("accounts", customerColumns(), (table) => ({
							emailUnique: unique(emailKey).on(table.email),
						})),
						subscriptions: subscriptionsWith(
							SubscriptionStatus,
							"cascade",
							"accounts",
						),
						invoices: defineTable(
							"invoices",
							{
								id: column.id(),
								accountId: column.uuid("account_id").notNull(),
							},
							(table) => ({
								accountFk: foreignKey("invoices_account_id_fk")
									.columns(table.accountId)
									.references((schema) => schema.accounts!.id!),
							}),
						),
						ledgerEntries,
					},
				});
			const keyTarget = async (): Promise<unknown[]> =>
				(
					await db.query(
						"select confrelid::regclass::text as target from pg_constraint where conname = 'subscriptions_customer_id_fk'",
					)
				).rows;
			const subscriptionRows = async (): Promise<unknown[]> =>
				(await db.query(`select "customer_id" from "subscriptions"`)).rows;

			it("refuses the new table when an index name it needs is held by a table it leaves in place", async () => {
				await seed();
				const renamed = renamedTo("customers_email_unique");

				const accepted = await plan(true, renamed);
				await apply(accepted);
				const refusals = [
					{
						table: "accounts",
						reason: expect.stringContaining(
							`"customers" in the database has the same columns as "accounts"`,
						),
					},
					{
						table: "accounts",
						reason: expect.stringContaining(
							`"customers_email_unique" already names an index on "customers"`,
						),
					},
					{
						table: "subscriptions",
						reason: expect.stringContaining(
							`Foreign key "subscriptions_customer_id_fk" references "customers" in the database and "accounts" in the schema`,
						),
					},
					{
						table: "invoices",
						reason: expect.stringContaining(
							`Foreign key "invoices_account_id_fk" references "accounts", which cannot be created yet`,
						),
					},
				];
				expect(accepted.refusals).toEqual(refusals);
				expect((await plan(false, renamed)).refusals).toEqual(refusals);
				// Neither the held table nor anything keyed to it is planned.
				expect(accepted.statements).toEqual([]);
				expect(await keyTarget()).toEqual([{ target: "customers" }]);
				expect(await subscriptionRows()).toEqual([{ customer_id: customerId }]);
			});

			it("refuses a new table that looks like a rename of one the schema no longer has, and creates nothing for it", async () => {
				await seed();
				const renamed = renamedTo("accounts_email_unique");
				const refusals = [
					{
						table: "accounts",
						reason: `"customers" in the database has the same columns as "accounts", which this migration would create empty, so this looks like a rename. Rename the table by hand with ALTER TABLE "customers" RENAME TO "accounts"; or, if nothing uses "customers", drop it by hand.`,
					},
					{
						table: "subscriptions",
						reason: expect.stringContaining(
							`"accounts" would be created empty, so the stored "customer_id" values would point at rows that do not exist.`,
						),
					},
					{
						table: "invoices",
						reason: expect.stringContaining(
							`Foreign key "invoices_account_id_fk" references "accounts", which cannot be created yet`,
						),
					},
				];

				expect((await plan(false, renamed)).refusals).toEqual(refusals);
				const accepted = await plan(true, renamed);
				expect(accepted.refusals).toEqual(refusals);
				expect(accepted.statements).toEqual([]);
				await apply(accepted);
				expect(await tableNames()).toEqual([
					"customers",
					"ledger_entries",
					"subscriptions",
				]);
				expect(await keyTarget()).toEqual([{ target: "customers" }]);
				expect(await subscriptionRows()).toEqual([{ customer_id: customerId }]);
			});

			it("refuses each renamed table, naming the table it replaces", async () => {
				await seed();
				const renamed = buildSchema({
					tables: {
						accounts: defineTable("accounts", customerColumns(), (table) => ({
							emailUnique: unique("accounts_email_unique").on(table.email),
						})),
						ledgerLines: defineTable(
							"ledger_lines",
							{
								id: column.uuid("id").primaryKey(),
								amount: column.integer("amount").notNull(),
							},
							() => ({ guard: immutable() }),
						),
					},
				});

				const accepted = await plan(true, renamed);
				expect(accepted.refusals).toEqual([
					{
						table: "accounts",
						reason: expect.stringContaining(
							`"customers" in the database has the same columns as "accounts"`,
						),
					},
					{
						table: "ledger_lines",
						reason: expect.stringContaining(
							`"ledger_entries" in the database has the same columns as "ledger_lines"`,
						),
					},
				]);
				expect(accepted.statements).toEqual([]);
			});
		});

		describe("live tables the schema does not declare", () => {
			it("leaves a removed plugin's tables alone without refusing", async () => {
				await apply(await plan());
				const withoutPlugin = buildSchema({ tables: { customers } });

				expect(await plan(false, withoutPlugin)).toEqual({
					statements: [],
					refusals: [],
					session: [],
					upToDate: true,
				});
			});

			it("creates a new table whose columns match no table the schema dropped", async () => {
				await apply(await plan());
				const swapped = buildSchema({
					tables: {
						customers,
						plans: defineTable("plans", {
							id: column.id(),
							name: column.text("name").notNull(),
						}),
					},
				});

				const migration = await plan(false, swapped);
				expect(migration.refusals).toEqual([]);
				await apply(migration);
				expect(await tableNames()).toEqual([
					"customers",
					"ledger_entries",
					"plans",
					"subscriptions",
				]);
			});

			it("creates every table beside the application's own on a first migration", async () => {
				// "users" holds every column "customers" has, and more, so only an exact match would be read as a rename.
				await db.exec(
					`create table "users" ("id" uuid primary key, "email" varchar(255) not null, "name" varchar(120), "created_at" timestamptz not null default now(), "password_hash" text); create table "app_notes" ("id" integer primary key, "status" text);`,
				);

				const first = await plan();
				expect(first.refusals).toEqual([]);
				await apply(first);
				expect((await plan()).upToDate).toBe(true);

				const grown = buildSchema({
					tables: {
						customers,
						subscriptions,
						ledgerEntries,
						plans: defineTable("plans", { id: column.id() }),
					},
				});
				const next = await plan(false, grown);
				expect(next.refusals).toEqual([]);
				await apply(next);
				expect(await tableNames()).toEqual([
					"app_notes",
					"customers",
					"ledger_entries",
					"plans",
					"subscriptions",
					"users",
				]);
			});
		});

		it("refuses an index on an existing table whose name another table holds", async () => {
			await apply(await plan());
			await db.exec(
				`create table "app_notes" ("id" integer primary key, "status" text); create index "subscriptions_status_idx" on "app_notes" ("status");`,
			);
			const indexed = buildSchema({
				tables: {
					customers,
					subscriptions: defineTable(
						"subscriptions",
						subscriptionColumns(SubscriptionStatus),
						(table) => ({
							customerIdx: index("subscriptions_customer_idx").on(
								table.customerId,
							),
							statusIdx: index("subscriptions_status_idx").on(table.status),
							customerFk: foreignKey("subscriptions_customer_id_fk")
								.columns(table.customerId)
								.references((schema) => schema.customers!.id!)
								.onDelete("cascade"),
						}),
					),
					ledgerEntries,
				},
			});

			const migration = await plan(true, indexed);
			await apply(migration);
			expect(migration.statements).toEqual([]);
			expect(migration.refusals).toEqual([
				{
					table: "subscriptions",
					reason: expect.stringContaining(
						`"subscriptions_status_idx" already names an index on "app_notes"`,
					),
				},
			]);
		});

		it("adds a foreign key from a new column to a new table", async () => {
			await apply(await plan());
			const planned = buildSchema({
				tables: {
					customers,
					plans: defineTable("plans", { id: column.id() }),
					subscriptions: defineTable(
						"subscriptions",
						{
							...subscriptionColumns(SubscriptionStatus),
							planId: column.bigint("plan_id"),
						},
						(table) => ({
							customerIdx: index("subscriptions_customer_idx").on(
								table.customerId,
							),
							customerFk: foreignKey("subscriptions_customer_id_fk")
								.columns(table.customerId)
								.references((schema) => schema.customers!.id!)
								.onDelete("cascade"),
							planFk: foreignKey("subscriptions_plan_id_fk")
								.columns(table.planId)
								.references((schema) => schema.plans!.id!),
						}),
					),
					ledgerEntries,
				},
			});

			const migration = await plan(false, planned);
			expect(migration.refusals).toEqual([]);
			await apply(migration);
			expect((await plan(false, planned)).upToDate).toBe(true);
		});

		it("reads the catalog one query at a time", async () => {
			// node-postgres deprecates overlapping queries on one client.
			let running = 0;
			let overlapped = false;
			await introspect({
				dialect: "postgres",
				query: async (sql, params) => {
					running += 1;
					overlapped ||= running > 1;
					try {
						return await query(sql, params);
					} finally {
						running -= 1;
					}
				},
			});
			expect(overlapped).toBe(false);
		});
	},
);

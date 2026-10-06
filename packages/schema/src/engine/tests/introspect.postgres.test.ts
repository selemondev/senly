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

const customers = defineTable(
	"customers",
	{
		id: column.uuid("id").primaryKey(),
		email: column.string("email", { length: 255 }).notNull(),
		name: column.text("name"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		emailUnique: unique("customers_email_unique").on(table.email),
	}),
);

const subscriptions = defineTable(
	"subscriptions",
	{
		id: column.id(),
		customerId: column.uuid("customer_id").notNull(),
		status: column
			.enumOf("status", SubscriptionStatus, {
				enumName: "subscription_status",
			})
			.notNull(),
		amount: column.decimal("amount", { precision: 12, scale: 2 }).notNull(),
		quantity: column.integer("quantity").default(1).notNull(),
		seats: column.bigint("seats"),
		active: column.boolean("active").default(true).notNull(),
		metadata: column.json("metadata"),
		startsOn: column.date("starts_on"),
		endedAt: column.timestamp("ended_at"),
	},
	(table) => ({
		customerIdx: index("subscriptions_customer_idx").on(table.customerId),
		customerFk: foreignKey("subscriptions_customer_id_fk")
			.columns(table.customerId)
			.references((schema) => schema.customers!.id!)
			.onDelete("cascade"),
	}),
);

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

const plan = async (acceptDataLoss?: boolean): Promise<MigrationPlan> =>
	diffSchema({
		schema,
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
			expect(refused.refusals[0]?.reason).toContain("nickname");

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
	},
);

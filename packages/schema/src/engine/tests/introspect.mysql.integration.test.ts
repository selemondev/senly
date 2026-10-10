// Runs introspect + diffSchema against a real MySQL, whose catalog spellings fakes can only guess at.
// Skips with a stated reason without docker, like the other oracle suites.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { column } from "@/builder/column";
import {
	foreignKey,
	immutable,
	index,
	nonNegative,
	unique,
} from "@/builder/constraints";
import { defineTable } from "@/builder/table";
import { buildSchema } from "@/engine/compiler";
import type { MigrationPlan } from "@/engine/diff/plan";
import { diffSchema } from "@/engine/diff/plan";
import type { QueryFn } from "@/engine/introspect/index";
import { introspect } from "@/engine/introspect/index";
import { oracleUnavailableReason } from "@/harness/oracle/docker";
import type { MysqlOracle } from "@/harness/oracle/mysql";
import { startMysql } from "@/harness/oracle/mysql";

const skip = oracleUnavailableReason();

// A backslash label exercises both the COLUMN_TYPE and the CHECK_CLAUSE escaping.
const Kind = { plain: "plain", slash: "a\\b" } as const;

const tablesWith = (options: {
	onDelete: "cascade" | "restrict";
	emailKey: "email" | "email-kind";
	/** SQL names for the two tables, which keep their key and constraint names when renamed. */
	owners?: string;
	pets?: string;
	petsCheck?: boolean;
}) => ({
	owners: defineTable(
		options.owners ?? "owners",
		{
			id: column.id(),
			email: column.string("email", { length: 64 }).notNull(),
			kind: column.enumOf("kind", Kind).notNull(),
			balance: column.decimal("balance", { precision: 12, scale: 2 }),
			logins: column.integer("logins").default(0).notNull(),
			verified: column.boolean("verified").default(false).notNull(),
			settings: column.json("settings"),
			createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		},
		(table) => ({
			emailUnique:
				options.emailKey === "email"
					? unique("owners_email_unique").on(table.email)
					: unique("owners_email_unique").on(table.email, table.kind),
			createdIdx: index("owners_created_idx").on(table.createdAt),
		}),
	),
	pets: defineTable(
		options.pets ?? "pets",
		{
			id: column.id(),
			ownerId: column.bigint("owner_id").notNull(),
			name: column.string("name", { length: 32 }),
		},
		(table) => ({
			ownerFk: foreignKey("pets_owner_id_fk")
				.columns(table.ownerId)
				.references((schema) => schema.owners!.id!)
				.onDelete(options.onDelete),
			...(options.petsCheck
				? { ownerCheck: nonNegative("pets_owner_check", table.ownerId) }
				: {}),
		}),
	),
	ledgerEntries: defineTable(
		"ledger_entries",
		{
			id: column.id(),
			amount: column.integer("amount").notNull(),
		},
		() => ({ guard: immutable() }),
	),
});

const schemaWith = (options: Parameters<typeof tablesWith>[0]) =>
	buildSchema({ tables: tablesWith(options) });

const tables = tablesWith({ onDelete: "cascade", emailKey: "email" });
const schema = buildSchema({ tables });

let mysql: MysqlOracle;

beforeAll(async () => {
	if (skip) return;
	mysql = await startMysql();
}, 300_000);

beforeEach(async () => {
	if (skip) return;
	await mysql.reset();
});

afterAll(async () => {
	await mysql?.teardown();
});

const query: QueryFn = async (sql, params) => {
	const [rows] = await mysql.connection.query(sql, params);
	// SAFETY: a select returns an array of row objects; DDL returns a result header instead.
	return {
		rows: Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [],
	};
};

const plan = async (
	target: unknown = schema,
	acceptDataLoss = false,
): Promise<MigrationPlan> =>
	diffSchema({
		schema: target,
		live: await introspect({ dialect: "mysql", query }),
		dialect: "mysql",
		acceptDataLoss,
	});

const apply = async (migration: MigrationPlan): Promise<void> => {
	for (const sql of [
		...migration.session,
		...migration.statements.map((entry) => entry.sql),
	]) {
		await mysql.connection.query(sql);
	}
};

const tableNames = async (): Promise<string[]> =>
	(
		(
			await mysql.connection.query(
				"select table_name as name from information_schema.tables where table_schema = database() and table_type = 'BASE TABLE' order by table_name",
			)
		)[0] as { name: string }[]
	).map((row) => row.name);

const upToDate = {
	statements: [],
	refusals: [],
	session: [],
	upToDate: true,
};

describe.skipIf(skip !== undefined)(
	"introspect + diffSchema against MySQL",
	{ timeout: 60_000 },
	() => {
		it("applies the plan to an empty database, then reports up to date", async () => {
			const first = await plan();
			expect(first.refusals).toEqual([]);
			expect(first.upToDate).toBe(false);

			await apply(first);
			expect(await plan()).toEqual(upToDate);
		});

		it("converges when a foreign key's emulation trigger name is hashed to fit 64 characters", async () => {
			const long = buildSchema({
				tables: {
					subscriptions: defineTable("subscriptions", { id: column.id() }),
					subscriptionItems: defineTable(
						"subscription_items",
						{
							id: column.id(),
							subscriptionId: column.bigint("subscription_id").notNull(),
						},
						(table) => ({
							subscriptionFk: foreignKey(
								"subscription_items_subscription_id_fk",
							)
								.columns(table.subscriptionId)
								.references((schema) => schema.subscriptions!.id!)
								.onDelete("cascade"),
						}),
					),
				},
			});

			await apply(await plan(long));
			expect(await plan(long)).toEqual(upToDate);
		});

		it("replaces a foreign key whose action changed and drops its emulation trigger", async () => {
			await apply(await plan());
			const restricted = schemaWith({
				onDelete: "restrict",
				emailKey: "email",
			});

			const migration = await plan(restricted);
			expect(migration.refusals).toEqual([]);
			expect(
				migration.statements.map((entry) => [entry.kind, entry.table]),
			).toEqual([
				["drop", "pets"],
				["drop", "pets"],
				["alter", "pets"],
			]);
			await apply(migration);

			const [rules] = await mysql.connection.query(
				"select delete_rule as rule from information_schema.referential_constraints where constraint_schema = database() and constraint_name = 'pets_owner_id_fk'",
			);
			expect(rules).toEqual([{ rule: "RESTRICT" }]);
			const [triggers] = await mysql.connection.query(
				"select trigger_name from information_schema.triggers where trigger_schema = database() and trigger_name like 'senly\\_fk\\_%'",
			);
			expect(triggers).toEqual([]);
			expect(await plan(restricted)).toEqual(upToDate);
		});

		it("keeps the old unique key when a stricter one fails to build", async () => {
			const loose = schemaWith({ onDelete: "cascade", emailKey: "email-kind" });
			await apply(await plan(loose));
			// The applied session set NO_BACKSLASH_ESCAPES, so `a\b` is spelled as is.
			await mysql.connection.query(
				"insert into `owners` (`email`, `kind`) values ('a@example.com', 'plain'), ('a@example.com', 'a\\b')",
			);

			const stricter = await plan(schema, true);
			expect(stricter.refusals).toEqual([]);
			await expect(apply(stricter)).rejects.toThrow(/duplicate/i);

			const [parts] = await mysql.connection.query(
				"select column_name as name from information_schema.statistics where table_schema = database() and index_name = 'owners_email_unique' order by seq_in_index",
			);
			expect(parts).toEqual([{ name: "email" }, { name: "kind" }]);

			await mysql.connection.query(
				"delete from `owners` where `kind` <> 'plain'",
			);
			await apply(await plan(schema, true));
			expect(await plan()).toEqual(upToDate);
		});

		describe("a table renamed in the schema but not in the database", () => {
			const seed = async (): Promise<void> => {
				await apply(await plan());
				await mysql.connection.query(
					"insert into `owners` (`email`, `kind`) values ('a@example.com', 'plain')",
				);
				await mysql.connection.query(
					"insert into `pets` (`owner_id`) values (1)",
				);
			};
			const keyTarget = async (): Promise<unknown> =>
				(
					await mysql.connection.query(
						"select referenced_table_name as target from information_schema.referential_constraints where constraint_schema = database() and constraint_name = 'pets_owner_id_fk'",
					)
				)[0];
			const emulationTriggers = async (): Promise<unknown> =>
				(
					await mysql.connection.query(
						"select event_object_table as on_table from information_schema.triggers where trigger_schema = database() and event_object_table <> 'ledger_entries'",
					)
				)[0];

			it("refuses the new table when a foreign key or check name it needs is held by a table it leaves in place", async () => {
				await seed();
				await mysql.connection.query(
					"alter table `pets` add constraint `pets_owner_check` check (`owner_id` >= 0)",
				);
				const renamed = schemaWith({
					onDelete: "cascade",
					emailKey: "email",
					pets: "animals",
					petsCheck: true,
				});

				const accepted = await plan(renamed, true);
				await apply(accepted);
				expect(accepted.refusals).toEqual([
					{
						table: "animals",
						reason: expect.stringContaining(
							`"pets" in the database has the same columns as "animals"`,
						),
					},
					{
						table: "animals",
						reason: expect.stringContaining(
							`"pets_owner_check" already names a check constraint on "pets"`,
						),
					},
					{
						table: "animals",
						reason: expect.stringContaining(
							`"pets_owner_id_fk" already names a foreign key on "pets"`,
						),
					},
				]);
				expect(accepted.statements).toEqual([]);
				expect(await keyTarget()).toEqual([{ target: "owners" }]);
			});

			it("refuses a new table that looks like a rename of one the schema no longer has, and creates nothing for it", async () => {
				await seed();
				const renamed = schemaWith({
					onDelete: "cascade",
					emailKey: "email",
					owners: "accounts",
				});
				const refusals = [
					{
						table: "accounts",
						reason:
							'"owners" in the database has the same columns as "accounts", which this migration would create empty, so this looks like a rename. Rename the table by hand with RENAME TABLE `owners` TO `accounts`; or, if nothing uses "owners", drop it by hand.',
					},
					{
						table: "pets",
						reason: expect.stringContaining(
							`Foreign key "pets_owner_id_fk" references "owners" in the database and "accounts" in the schema`,
						),
					},
				];

				expect((await plan(renamed)).refusals).toEqual(refusals);
				const accepted = await plan(renamed, true);
				expect(accepted.refusals).toEqual(refusals);
				expect(accepted.statements).toEqual([]);
				await apply(accepted);
				expect(await tableNames()).toEqual([
					"ledger_entries",
					"owners",
					"pets",
					"senly_truncate_bee8947f",
				]);
				expect(await keyTarget()).toEqual([{ target: "owners" }]);
				expect(await emulationTriggers()).toEqual([{ on_table: "owners" }]);
			});
		});

		describe("live tables the schema does not declare", () => {
			it("leaves a removed plugin's tables alone without refusing", async () => {
				await apply(await plan());
				const withoutPlugin = buildSchema({
					tables: { owners: tables.owners },
				});

				expect(await plan(withoutPlugin)).toEqual(upToDate);
			});

			it("creates every table beside the application's own on a first migration, and a new one after", async () => {
				// "users" holds every column "pets" has, and more, so only an exact match would be read as a rename.
				await mysql.connection.query(
					"create table `users` (`id` bigint primary key, `owner_id` bigint not null, `name` varchar(32), `password_hash` text)",
				);
				await mysql.connection.query(
					"create table `app_notes` (`id` int primary key, `status` text)",
				);

				const first = await plan();
				expect(first.refusals).toEqual([]);
				await apply(first);
				expect(await plan()).toEqual(upToDate);

				const grown = buildSchema({
					tables: {
						...tables,
						plans: defineTable("plans", { id: column.id() }),
					},
				});
				const next = await plan(grown);
				expect(next.refusals).toEqual([]);
				await apply(next);
				expect(await tableNames()).toEqual([
					"app_notes",
					"ledger_entries",
					"owners",
					"pets",
					"plans",
					"senly_truncate_bee8947f",
					"users",
				]);
			});
		});
	},
);

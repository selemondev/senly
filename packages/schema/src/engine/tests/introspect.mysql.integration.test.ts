import { setDefaultTimeout } from "bun:test";

// Runs introspect + diffSchema against a real MySQL, whose catalog spellings fakes can only guess at.
// Skips with a stated reason without docker, like the other oracle suites.
import type { RowDataPacket } from "mysql2/promise";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { column } from "@/builder/column";
import {
	foreignKey,
	freezeWhen,
	immutable,
	index,
	nonNegative,
	unique,
} from "@/builder/constraints";
import { and, not, or } from "@/builder/expressions";
import { definePlugin } from "@/builder/plugin";
import { defineTable } from "@/builder/table";
import { buildSchema } from "@/engine/compiler";
import type { MigrationPlan, PlannedStatement } from "@/engine/diff/plan";
import { diffSchema } from "@/engine/diff/plan";
import type { QueryFn } from "@/engine/introspect/index";
import { introspect } from "@/engine/introspect/index";
import type { SchemaIR, SchemaTableInput, TableExtraInput } from "@/engine/ir";
import { registrySQL } from "@/engine/registry";
import { oracleUnavailableReason } from "@/harness/oracle/docker";
import type { MysqlOracle } from "@/harness/oracle/mysql";
import { startMysql } from "@/harness/oracle/mysql";

import { TOPOLOGIES } from "../../../bench/fixtures";
import {
	prepareFixture,
	plan as benchmarkPlan,
} from "../../../bench/workloads";

const skip = oracleUnavailableReason();

// A backslash label exercises both the COLUMN_TYPE and the CHECK_CLAUSE escaping.
const Kind = { plain: "plain", slash: "a\\b" } as const;

type PetsTableExtras =
	| { ownerFk: TableExtraInput }
	| { ownerFk: TableExtraInput; ownerCheck: TableExtraInput };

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
		(table): PetsTableExtras => {
			const ownerFk = foreignKey("pets_owner_id_fk")
				.columns(table.ownerId)
				.references((schema) => schema.owners!.id!)
				.onDelete(options.onDelete);
			if (options.petsCheck) {
				return {
					ownerFk,
					ownerCheck: nonNegative("pets_owner_check", table.ownerId),
				};
			}
			return { ownerFk };
		},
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
		rows: Array.isArray(rows) ? (rows as RowDataPacket[]) : [],
	};
};

const plan = async (
	target: SchemaIR<Record<string, SchemaTableInput>> = schema,
	acceptDataLoss = false,
	renames?: ReadonlyArray<{ from: string; to: string }>,
): Promise<MigrationPlan> =>
	diffSchema({
		schema: target,
		live: await introspect({ dialect: "mysql", query }),
		dialect: "mysql",
		acceptDataLoss,
		renames,
	});

const apply = async (migration: MigrationPlan): Promise<void> => {
	for (const sql of [
		...migration.session,
		...migration.statements.map((entry) => entry.sql),
	]) {
		await mysql.connection.query(sql);
	}
};

const tableNames = async (): Promise<string[]> => {
	const [rows] = await mysql.connection.query<
		(RowDataPacket & { name: string })[]
	>(
		"select table_name as name from information_schema.tables where table_schema = database() and table_type = 'BASE TABLE' and table_name <> 'senly_tables' order by table_name",
	);
	return rows.map((row) => row.name);
};

const ddl = (migration: MigrationPlan): PlannedStatement[] =>
	migration.statements.filter((entry) => entry.kind !== "registry");

const registryRows = async (): Promise<
	{ table_name: string; owner: string }[]
> => {
	const [rows] = await mysql.connection.query<
		(RowDataPacket & { table_name: string; owner: string })[]
	>("select `table_name`, `owner` from `senly_tables` order by `table_name`");
	return rows;
};

const ownedRename = (from: string, to: string) =>
	`"${from}" in the database belongs to the application, which no longer declares it and would get "${to}" created empty, so this looks like a rename. Rename the table by hand with RENAME TABLE \`${from}\` TO \`${to}\`; or, if nothing uses "${from}", drop it by hand.`;

const upToDate = {
	statements: [],
	refusals: [],
	session: [],
	upToDate: true,
};

describe.skipIf(skip !== undefined)(
	"introspect + diffSchema against MySQL",
	() => {
		setDefaultTimeout(60_000);
		it.each(TOPOLOGIES)(
			"applies the %s benchmark plan and converges",
			async (topology) => {
				const { schema: target } = prepareFixture(topology, 12);
				await apply(benchmarkPlan(target, "mysql"));
				const second = await plan(target);
				expect(second.refusals).toEqual([]);
				expect(second.upToDate).toBe(true);
			},
		);
		it("applies the plan to an empty database, then reports up to date", async () => {
			const first = await plan();
			expect(first.refusals).toEqual([]);
			expect(first.upToDate).toBe(false);

			await apply(first);
			expect(await plan()).toEqual(upToDate);
		});

		it("replaces an installed freeze guard whose frozen statuses or writable columns changed", async () => {
			const payments = (frozen: [string, ...string[]], writableNote: boolean) =>
				buildSchema({
					tables: {
						payments: defineTable(
							"payments",
							{
								id: column.id(),
								status: column.string("status", { length: 20 }).notNull(),
								amount: column.integer("amount").notNull(),
								note: column.text("note"),
							},
							(table) => ({
								guard: freezeWhen(table.status, frozen, {
									writable: writableNote ? [table.note] : [],
								}),
							}),
						),
					},
				});
			const before = payments(["PAID", "VOID"], false);
			const after = payments(["PAID"], true);
			await apply(await plan(before));
			expect(await plan(before)).toEqual(upToDate);
			await mysql.connection.query(
				"insert into `payments` (`status`, `amount`) values ('PAID', 10), ('VOID', 10)",
			);

			const migration = await plan(after);
			expect(
				ddl(migration).some((entry) =>
					entry.sql.startsWith("create trigger `senly_guard_payments_update`"),
				),
			).toBe(true);
			await apply(migration);
			expect(await plan(after)).toEqual(upToDate);

			await mysql.connection.query(
				"update `payments` set `status` = 'PAID' where `status` = 'VOID'",
			);
			await mysql.connection.query("update `payments` set `note` = 'receipt'");
			await expect(
				mysql.connection.query("update `payments` set `amount` = 20"),
			).rejects.toThrow(/guard=freeze/);
			await expect(
				mysql.connection.query("update `payments` set `status` = 'VOID'"),
			).rejects.toThrow(/guard=freeze/);
			await expect(
				mysql.connection.query("delete from `payments`"),
			).rejects.toThrow(/guard=freeze/);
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
			expect(ddl(migration).map((entry) => [entry.kind, entry.table])).toEqual([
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

		describe("index definitions", () => {
			const InvoiceStatus = {
				draft: "DRAFT",
				open: "OPEN",
				void: "VOID",
			} as const;

			const invoicesWith = (options: { purpose: boolean }) =>
				buildSchema({
					tables: {
						invoices: defineTable(
							"invoices",
							{
								id: column.id(),
								number: column.string("number", { length: 32 }),
								subscriptionId: column.bigint("subscription_id"),
								periodStart: column.timestamptz("period_start"),
								status: column.enumOf("status", InvoiceStatus).notNull(),
								prorationPurpose: column.string("proration_purpose", {
									length: 32,
								}),
								deleted: column.boolean("deleted").default(false).notNull(),
								reference: column.string("reference", { length: 32 }),
							},
							(table) => ({
								numberUnique: unique("invoices_number_idx")
									.on(table.number)
									.when(table.number.isNotNull()),
								periodUnique: unique("invoices_subscription_period_idx")
									.on(table.subscriptionId, table.periodStart)
									.when(
										and(
											table.subscriptionId.isNotNull(),
											table.periodStart.isNotNull(),
											table.status.ne("VOID"),
											...(options.purpose
												? [table.prorationPurpose.isNull()]
												: []),
										),
									),
								liveUnique: unique("invoices_live_reference_idx")
									.on(table.reference)
									.when(
										and(
											table.deleted.eq(false),
											table.status.in(["DRAFT", "OPEN"]),
											or(
												table.reference.like("a%"),
												not(table.reference.isNull()),
											),
										),
									),
								openUnique: unique("invoices_open_idx")
									.on(table.subscriptionId)
									.when(table.status.in(["OPEN"])),
								notDraftUnique: unique("invoices_not_draft_idx")
									.on(table.reference, table.periodStart)
									.when(table.status.notIn(["DRAFT", "VOID"])),
							}),
						),
					},
				});

			const periodColumn = "senly_invoices_subscription_period_idx";

			it("reports a fresh database up to date, whatever spelling the catalog gives each predicate", async () => {
				const target = invoicesWith({ purpose: true });
				await apply(await plan(target));
				const live = await introspect({ dialect: "mysql", query });
				const indexes = live.tables.find(
					(entry) => entry.name === "invoices",
				)?.indexes;

				expect(
					indexes?.find(
						(entry) => entry.name === "invoices_subscription_period_idx",
					)?.predicate,
				).toContain("proration_purpose");
				expect(
					indexes?.find((entry) => entry.name === "invoices_number_idx")
						?.predicate,
				).toBeUndefined();
				expect(await plan(target)).toEqual(upToDate);
			});

			it("rewrites the predicate column of a unique key whose live condition lost a term", async () => {
				const target = invoicesWith({ purpose: true });
				await apply(await plan(target));
				await mysql.connection.query(
					`alter table \`invoices\` modify column \`${periodColumn}\` tinyint generated always as (case when \`status\` <> 'VOID' then 1 else null end) stored`,
				);

				const migration = await plan(target);
				expect(migration.refusals).toEqual([]);
				expect(ddl(migration).map((entry) => entry.sql)).toEqual([
					`alter table \`invoices\` modify column \`${periodColumn}\` tinyint generated always as (case when (\`status\` != 'VOID') AND (\`proration_purpose\` is null) then 1 else null end) stored;`,
				]);
				await apply(migration);
				expect(await plan(target)).toEqual(upToDate);
			});

			it("rebuilds a unique key whose live definition has no predicate column", async () => {
				const target = invoicesWith({ purpose: true });
				await apply(await plan(target));
				await mysql.connection.query(
					"drop index `invoices_subscription_period_idx` on `invoices`",
				);
				await mysql.connection.query(
					`alter table \`invoices\` drop column \`${periodColumn}\``,
				);
				await mysql.connection.query(
					"create unique index `invoices_subscription_period_idx` on `invoices` (`subscription_id`, `period_start`)",
				);

				const migration = await plan(target);
				expect(migration.refusals).toEqual([]);
				expect(ddl(migration).map((entry) => entry.kind)).toEqual([
					"add-column",
					"add-index",
					"drop",
					"alter",
				]);
				await apply(migration);
				expect(await plan(target)).toEqual(upToDate);
			});

			it("rebuilds an index whose key columns changed and whose predicate stayed", async () => {
				const target = invoicesWith({ purpose: true });
				await apply(await plan(target));
				await mysql.connection.query(
					"drop index `invoices_not_draft_idx` on `invoices`",
				);
				await mysql.connection.query(
					`alter table \`invoices\` drop column \`senly_invoices_not_draft_idx\``,
				);
				await mysql.connection.query(
					"alter table `invoices` add column `senly_invoices_not_draft_idx` tinyint generated always as (case when `status` not in ('DRAFT', 'VOID') then 1 else null end) stored",
				);
				await mysql.connection.query(
					"create unique index `invoices_not_draft_idx` on `invoices` (`reference`, `senly_invoices_not_draft_idx`)",
				);

				const migration = await plan(target);
				expect(migration.refusals).toEqual([]);
				expect(ddl(migration).map((entry) => entry.kind)).toEqual([
					"add-index",
					"drop",
					"alter",
				]);
				await apply(migration);
				expect(await plan(target)).toEqual(upToDate);
			});

			it("refuses a predicate that drops a condition until data loss is accepted", async () => {
				await apply(await plan(invoicesWith({ purpose: true })));
				const relaxed = invoicesWith({ purpose: false });

				const refused = await plan(relaxed);
				expect(refused.statements).toEqual([]);
				expect(refused.refusals).toHaveLength(1);
				expect(refused.refusals[0]?.reason).toContain(
					"invoices_subscription_period_idx",
				);

				const accepted = await plan(relaxed, true);
				expect(ddl(accepted).map((entry) => entry.kind)).toEqual(["alter"]);
				await apply(accepted);
				expect(await plan(relaxed)).toEqual(upToDate);
			});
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
			const keyTarget = async (): Promise<{ target: string }[]> => {
				const [rows] = await mysql.connection.query<
					(RowDataPacket & { target: string })[]
				>(
					"select referenced_table_name as target from information_schema.referential_constraints where constraint_schema = database() and constraint_name = 'pets_owner_id_fk'",
				);
				return rows;
			};
			const emulationTriggers = async (): Promise<{ on_table: string }[]> => {
				const [rows] = await mysql.connection.query<
					(RowDataPacket & { on_table: string })[]
				>(
					"select event_object_table as on_table from information_schema.triggers where trigger_schema = database() and event_object_table <> 'ledger_entries'",
				);
				return rows;
			};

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
					{ table: "animals", reason: ownedRename("pets", "animals") },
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

			it("applies a rename pair, keeps the rows, and moves the registry row", async () => {
				await seed();
				const renamed = schemaWith({
					onDelete: "cascade",
					emailKey: "email",
					owners: "accounts",
				});
				const migration = await plan(renamed, false, [
					{ from: "owners", to: "accounts" },
				]);

				expect(migration.refusals).toEqual([]);
				expect(migration.statements[0]?.sql).toBe(
					"RENAME TABLE `owners` TO `accounts`;",
				);
				await apply(migration);
				expect(await tableNames()).toEqual([
					"accounts",
					"ledger_entries",
					"pets",
					"senly_truncate_bee8947f",
				]);
				expect(await keyTarget()).toEqual([{ target: "accounts" }]);
				expect(
					(
						await mysql.connection.query("select count(*) as n from `accounts`")
					)[0],
				).toEqual([{ n: 1 }]);
				const recorded = await registryRows();
				expect(recorded.map((row) => row.table_name)).toContain("accounts");
				expect(recorded.map((row) => row.table_name)).not.toContain("owners");
			});

			it("refuses a new table that looks like a rename of one the schema no longer has, and creates nothing for it", async () => {
				await seed();
				const renamed = schemaWith({
					onDelete: "cascade",
					emailKey: "email",
					owners: "accounts",
				});
				const refusals = [
					{ table: "accounts", reason: ownedRename("owners", "accounts") },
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

		describe("tables Senly records in senly_tables", () => {
			const ledgerLines = defineTable(
				"ledger_lines",
				{
					id: column.id(),
					amount: column.integer("amount").notNull(),
					memo: column.text("memo"),
				},
				() => ({ guard: immutable() }),
			);
			const renamedLedger = buildSchema({
				tables: { owners: tables.owners, pets: tables.pets, ledgerLines },
			});

			it("refuses a renamed table that also gains a column, and creates nothing for it", async () => {
				await apply(await plan());
				await mysql.connection.query(
					"insert into `ledger_entries` (`amount`) values (5)",
				);
				const refusals = [
					{
						table: "ledger_lines",
						reason: ownedRename("ledger_entries", "ledger_lines"),
					},
				];

				expect((await plan(renamedLedger)).refusals).toEqual(refusals);
				const accepted = await plan(renamedLedger, true);
				expect(accepted.refusals).toEqual(refusals);
				expect(accepted.statements).toEqual([]);
				await apply(accepted);
				expect(await tableNames()).toEqual([
					"ledger_entries",
					"owners",
					"pets",
					"senly_truncate_bee8947f",
				]);
			});

			it("without a registry, creates the renamed table and backfills the registry", async () => {
				await apply(await plan());
				await mysql.connection.query("drop table `senly_tables`");

				const backfill = await plan();
				expect(backfill.refusals).toEqual([]);
				expect(ddl(backfill)).toEqual([]);
				expect(backfill.statements.map((entry) => entry.sql)).toEqual(
					registrySQL("mysql", schema.tables),
				);

				const migration = await plan(renamedLedger);
				expect(migration.refusals).toEqual([]);
				await apply(migration);
				expect(await registryRows()).toEqual([
					{ table_name: "ledger_lines", owner: "app" },
					{ table_name: "owners", owner: "app" },
					{ table_name: "pets", owner: "app" },
				]);
				expect(await plan(renamedLedger)).toEqual(upToDate);
			});

			it("refuses only the application's rename when one plugin replaces another", async () => {
				const pluginTable = (name: string, table: string) =>
					definePlugin({
						name,
						tables: () => ({
							[table]: defineTable(table, {
								id: column.id(),
								total: column.integer("total").notNull(),
							}),
						}),
					});
				await apply(
					await plan(
						buildSchema({
							tables,
							plugins: [pluginTable("billing", "invoices")],
						}),
					),
				);
				const next = buildSchema({
					tables: { owners: tables.owners, pets: tables.pets, ledgerLines },
					plugins: [pluginTable("payments", "payments")],
				});

				const migration = await plan(next);
				expect(migration.refusals).toEqual([
					{
						table: "ledger_lines",
						reason: ownedRename("ledger_entries", "ledger_lines"),
					},
				]);
				await apply(migration);
				expect(await registryRows()).toEqual([
					{ table_name: "invoices", owner: "plugin:billing" },
					{ table_name: "ledger_entries", owner: "app" },
					{ table_name: "owners", owner: "app" },
					{ table_name: "payments", owner: "plugin:payments" },
					{ table_name: "pets", owner: "app" },
				]);
			});
		});
	},
);

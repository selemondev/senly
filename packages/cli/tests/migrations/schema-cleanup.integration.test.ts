import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import { runPendingSteps } from "../../src/migrations/run-steps";
import { schemaCleanup } from "../../src/migrations/steps/2026-11-28-10-schema-cleanup";
import { tableExists } from "../../src/migrations/tables";

const SESSION_TRIGGERS = [
	"senly_fk_session_events_session_events_session_id_check_db4d00c",
	"senly_fk_session_events_session_events_event_id_events__755cc58",
];

const OLD_SCHEMA = {
	postgres: [
		`create table "event_object_sequences" ("object_type" varchar(50) not null, "object_id" varchar(255) not null, "last_sequence" integer not null default 0, primary key ("object_type", "object_id"))`,
		`insert into "event_object_sequences" values ('invoice', '01937a00-0000-7000-8000-000000000001', 5), ('customer', '01937a00-0000-7000-8000-000000000002', 2)`,
		`create table "invoice_number_sequences" ("id" uuid primary key, "prefix" varchar(20) not null unique, "last_value" integer not null default 0)`,
		`insert into "invoice_number_sequences" values ('01937a00-0000-7000-8000-000000000011', 'INV-', 7), ('01937a00-0000-7000-8000-000000000012', 'CN-', 3)`,
		`create table "session_events" ("id" uuid primary key, "session_id" uuid not null references "checkout_sessions" ("id") on delete cascade, "event_id" uuid not null references "events" ("id") on delete cascade)`,
		`alter table "customers" add column "balance" bigint not null default 0`,
		`alter table "agent_authorization_policies" add column "max_amount" bigint not null default 1 constraint "agent_authorization_policies_max_amount_check" check ("max_amount" > 0)`,
		`insert into "sequences" values ('invoice_number', 'INV-', 9)`,
		`insert into "senly_tables" ("table_name", "owner") values ('event_object_sequences', 'app'), ('invoice_number_sequences', 'app'), ('session_events', 'app')`,
	],
	mysql: [
		"create table `event_object_sequences` (`object_type` varchar(50) not null, `object_id` varchar(255) not null, `last_sequence` integer not null default 0, primary key (`object_type`, `object_id`))",
		"insert into `event_object_sequences` values ('invoice', '01937a00-0000-7000-8000-000000000001', 5), ('customer', '01937a00-0000-7000-8000-000000000002', 2)",
		"create table `invoice_number_sequences` (`id` char(36) primary key, `prefix` varchar(20) not null unique, `last_value` integer not null default 0)",
		"insert into `invoice_number_sequences` values ('01937a00-0000-7000-8000-000000000011', 'INV-', 7), ('01937a00-0000-7000-8000-000000000012', 'CN-', 3)",
		"create table `session_events` (`id` char(36) primary key, `session_id` char(36) not null, `event_id` char(36) not null)",
		`create trigger \`${SESSION_TRIGGERS[0]}\` before delete on \`checkout_sessions\` for each row delete from \`session_events\` where \`session_id\` = old.\`id\``,
		`create trigger \`${SESSION_TRIGGERS[1]}\` before delete on \`events\` for each row delete from \`session_events\` where \`event_id\` = old.\`id\``,
		"alter table `customers` add column `balance` bigint not null default 0",
		"alter table `agent_authorization_policies` add column `max_amount` bigint not null default 1, add constraint `agent_authorization_policies_max_amount_check` check (`max_amount` > 0)",
		"insert into `sequences` values ('invoice_number', 'INV-', 9)",
		"insert into `senly_tables` (`table_name`, `owner`) values ('event_object_sequences', 'app'), ('invoice_number_sequences', 'app'), ('session_events', 'app')",
	],
} as const;

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"the schema cleanup step on %s",
	(engine) => {
		let db: MigratedDatabase;
		const dialect = engine === "postgres:16" ? "postgres" : "mysql";
		const q = (name: string) =>
			dialect === "postgres" ? `"${name}"` : `\`${name}\``;
		const count = async (sql: string): Promise<number> =>
			Number((await db.query(sql)).rows[0]?.total ?? 0);
		const run = () =>
			runPendingSteps(
				{
					query: db.query,
					dialect,
					steps: [schemaCleanup],
					schemaTables: new Set(schemaCleanup.tables),
					rerun: "npx @senly/cli migrate",
				},
				"after_diff",
			);

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout([]));
			for (const sql of OLD_SCHEMA[dialect]) await db.query(sql);
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("resumes after the first statement, merges both counters into sequences and drops the unused schema", async () => {
			expect(await schemaCleanup.isApplied(db.query, dialect)).toBe(false);
			const [copyEvents, dropEvents] = schemaCleanup.statements(dialect, null);
			await db.query(copyEvents!.sql);
			await db.query(dropEvents!.sql);

			expect(await run()).toEqual([schemaCleanup.id]);
			expect(await schemaCleanup.isApplied(db.query, dialect)).toBe(true);

			const rows = (
				await db.query(
					`select ${q("scope")} as scope, ${q("key")} as k, ${q("last_value")} as v from ${q("sequences")} order by ${q("scope")}, ${q("key")}`,
				)
			).rows.map((row) => [String(row.scope), String(row.k), Number(row.v)]);
			expect(rows).toEqual([
				["event:customer", "01937a00-0000-7000-8000-000000000002", 2],
				["event:invoice", "01937a00-0000-7000-8000-000000000001", 5],
				["invoice_number", "CN-", 3],
				["invoice_number", "INV-", 9],
			]);

			for (const table of [
				"event_object_sequences",
				"invoice_number_sequences",
				"session_events",
			]) {
				expect(await tableExists(db.query, dialect, table)).toBe(false);
			}
			const schema = dialect === "postgres" ? "current_schema()" : "database()";
			expect(
				await count(
					`select count(*) as total from information_schema.columns where table_schema = ${schema} and ((table_name = 'customers' and column_name = 'balance') or (table_name = 'agent_authorization_policies' and column_name = 'max_amount'))`,
				),
			).toBe(0);
			expect(
				await count(
					`select count(*) as total from ${q("senly_tables")} where ${q("table_name")} in ('event_object_sequences', 'invoice_number_sequences', 'session_events')`,
				),
			).toBe(0);
			if (dialect === "mysql") {
				expect(
					await count(
						`select count(*) as total from information_schema.triggers where trigger_schema = database() and trigger_name in ('${SESSION_TRIGGERS.join("', '")}')`,
					),
				).toBe(0);
			}

			expect(await run()).toEqual([]);
		}, 300_000);
	},
);

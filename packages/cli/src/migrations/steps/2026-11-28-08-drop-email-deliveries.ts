import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepStatement } from "../step";
import { tableExists } from "../tables";

const EMAIL_DELIVERIES = "email_deliveries";
const STATUS_TYPE = "email_delivery_status";

const dropped = async (query: QueryFn, dialect: SqlDialect) =>
	!(await tableExists(query, dialect, EMAIL_DELIVERIES));

const typeDropped = async (query: QueryFn) =>
	Number(
		(
			await query(
				`select count(*) as total from pg_type t join pg_namespace n on n.oid = t.typnamespace where n.nspname = current_schema() and t.typname = '${STATUS_TYPE}'`,
			)
		).rows[0]?.total ?? 0,
	) === 0;

export const dropEmailDeliveries: MigrationStep = {
	id: "2026-11-28-08-drop-email-deliveries",
	position: "after_diff",
	tables: ["customers"],
	retires: [EMAIL_DELIVERIES],
	statements: (dialect): StepStatement[] =>
		dialect === "postgres"
			? [
					{
						sql: `drop table "${EMAIL_DELIVERIES}"`,
						done: (query) => dropped(query, dialect),
					},
					{ sql: `drop type "${STATUS_TYPE}"`, done: typeDropped },
				]
			: [
					{
						sql: `drop table \`${EMAIL_DELIVERIES}\``,
						done: (query) => dropped(query, dialect),
					},
				],
	isApplied: async (query, dialect) =>
		(await dropped(query, dialect)) &&
		(dialect === "mysql" || (await typeDropped(query))),
};

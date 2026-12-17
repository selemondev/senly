import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepStatement } from "../step";

const DELIVERIES = "plugin_hook_deliveries";
const STATUS_TYPE = "plugin_hook_delivery_status";
const NEXT_TYPE = "plugin_hook_delivery_status_next";
const MYSQL_CHECK = "senly_enum_plugin_hook_deliveries_status";
const LABELS = ["pending", "failed"] as const;
const LABEL_LIST = LABELS.map((label) => `'${label}'`).join(", ");

const labelsOf = async (query: QueryFn, type: string): Promise<string[]> =>
	(
		await query(
			`select e.enumlabel as label from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = '${type}' and t.typnamespace = to_regnamespace(current_schema())::oid order by e.enumsortorder`,
		)
	).rows.map((row) => String(row.label));

const postgresFinished = async (query: QueryFn): Promise<boolean> =>
	(await labelsOf(query, STATUS_TYPE)).join(",") === LABELS.join(",") &&
	(await labelsOf(query, NEXT_TYPE)).length === 0;

const mysqlFinished = async (query: QueryFn): Promise<boolean> =>
	String(
		(
			await query(
				`select column_type as type from information_schema.columns where table_schema = database() and table_name = '${DELIVERIES}' and column_name = 'status'`,
			)
		).rows[0]?.type ?? "",
	).replaceAll(" ", "") === `enum(${LABEL_LIST.replaceAll(" ", "")})`;

const noCompletedRows = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<boolean> =>
	Number(
		(
			await query(
				dialect === "postgres"
					? `select count(*) as total from "${DELIVERIES}" where "status"::text = 'completed'`
					: `select count(*) as total from \`${DELIVERIES}\` where \`status\` = 'completed'`,
			)
		).rows[0]?.total ?? 0,
	) === 0;

const postgresStatements = (): StepStatement[] => [
	{
		sql: `delete from "${DELIVERIES}" where "status"::text = 'completed'`,
		done: async (query) =>
			(await postgresFinished(query)) ||
			(await noCompletedRows(query, "postgres")),
	},
	{
		sql: `create type "${NEXT_TYPE}" as enum (${LABEL_LIST})`,
		done: async (query) =>
			(await postgresFinished(query)) ||
			(await labelsOf(query, NEXT_TYPE)).length > 0,
	},
	{
		sql: `alter table "${DELIVERIES}" alter column "status" drop default, alter column "status" type "${NEXT_TYPE}" using "status"::text::"${NEXT_TYPE}", alter column "status" set default 'pending'`,
		done: async (query) =>
			(await postgresFinished(query)) ||
			(
				await query(
					`select udt_name as type from information_schema.columns where table_schema = current_schema() and table_name = '${DELIVERIES}' and column_name = 'status'`,
				)
			).rows[0]?.type === NEXT_TYPE,
	},
	{
		sql: `drop type "${STATUS_TYPE}"`,
		done: async (query) =>
			(await postgresFinished(query)) ||
			(await labelsOf(query, STATUS_TYPE)).length === 0,
	},
	{
		sql: `alter type "${NEXT_TYPE}" rename to "${STATUS_TYPE}"`,
		done: postgresFinished,
	},
];

const mysqlStatements = (): StepStatement[] => [
	{
		sql: `delete from \`${DELIVERIES}\` where \`status\` = 'completed'`,
		done: (query) => noCompletedRows(query, "mysql"),
	},
	{
		sql: `alter table \`${DELIVERIES}\` drop check \`${MYSQL_CHECK}\`, modify column \`status\` enum(${LABEL_LIST}) not null default 'pending', add constraint \`${MYSQL_CHECK}\` check (\`status\` in (${LABEL_LIST}))`,
		done: mysqlFinished,
	},
];

export const dropCompletedPluginHooks: MigrationStep = {
	id: "2026-11-28-09-drop-completed-plugin-hooks",
	position: "before_diff",
	tables: [DELIVERIES],
	statements: (dialect) =>
		dialect === "postgres" ? postgresStatements() : mysqlStatements(),
	isApplied: (query, dialect) =>
		dialect === "postgres" ? postgresFinished(query) : mysqlFinished(query),
};

import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepColumn, StepStatement } from "../step";
import { tableExists } from "../tables";

const SEQUENCES = "sequences";
const EVENT_SEQUENCES = "event_object_sequences";
const INVOICE_SEQUENCES = "invoice_number_sequences";
const SESSION_EVENTS = "session_events";
const REGISTRY = "senly_tables";
const RETIRED_TABLES = [EVENT_SEQUENCES, INVOICE_SEQUENCES, SESSION_EVENTS];
const RETIRED_COLUMNS: readonly StepColumn[] = [
	{ table: "customers", column: "balance" },
	{ table: "agent_authorization_policies", column: "max_amount" },
];
const MAX_AMOUNT_CHECK = "agent_authorization_policies_max_amount_check";
const SESSION_EVENT_TRIGGERS = [
	"senly_fk_session_events_session_events_session_id_check_db4d00c",
	"senly_fk_session_events_session_events_event_id_events__755cc58",
];

const q = (dialect: SqlDialect, name: string): string =>
	dialect === "postgres" ? `"${name}"` : `\`${name}\``;

const countOf = async (query: QueryFn, sql: string): Promise<number> =>
	Number((await query(sql)).rows[0]?.total ?? 0);

const columnExists = async (
	query: QueryFn,
	dialect: SqlDialect,
	{ table, column }: StepColumn,
): Promise<boolean> =>
	(await countOf(
		query,
		`select count(*) as total from information_schema.columns where table_schema = ${dialect === "postgres" ? "current_schema()" : "database()"} and table_name = '${table}' and column_name = '${column}'`,
	)) > 0;

const mysqlCheckExists = async (
	query: QueryFn,
	table: string,
	name: string,
): Promise<boolean> =>
	(await countOf(
		query,
		`select count(*) as total from information_schema.table_constraints where constraint_schema = database() and table_name = '${table}' and constraint_name = '${name}' and constraint_type = 'CHECK'`,
	)) > 0;

const mysqlTriggerExists = async (
	query: QueryFn,
	name: string,
): Promise<boolean> =>
	(await countOf(
		query,
		`select count(*) as total from information_schema.triggers where trigger_schema = database() and trigger_name = '${name}'`,
	)) > 0;

const tableGone = async (
	query: QueryFn,
	dialect: SqlDialect,
	table: string,
): Promise<boolean> => !(await tableExists(query, dialect, table));

const registryClean = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<boolean> =>
	(await tableGone(query, dialect, REGISTRY)) ||
	(await countOf(
		query,
		`select count(*) as total from ${q(dialect, REGISTRY)} where ${q(dialect, "table_name")} in (${RETIRED_TABLES.map((table) => `'${table}'`).join(", ")})`,
	)) === 0;

const copySql = (
	dialect: SqlDialect,
	from: string,
	scope: string,
	key: string,
	value: string,
): string => {
	const c = (name: string) => q(dialect, name);
	return dialect === "postgres"
		? `insert into ${c(SEQUENCES)} (${c("scope")}, ${c("key")}, ${c("last_value")}) select ${scope}, ${c(key)}, ${c(value)} from ${c(from)} on conflict (${c("scope")}, ${c("key")}) do update set ${c("last_value")} = greatest(${c(SEQUENCES)}.${c("last_value")}, excluded.${c("last_value")})`
		: `insert into ${c(SEQUENCES)} (${c("scope")}, ${c("key")}, ${c("last_value")}) select * from (select ${scope} as ${c("copied_scope")}, ${c(key)} as ${c("copied_key")}, ${c(value)} as ${c("copied_value")} from ${c(from)}) as ${c("copied")} on duplicate key update ${c("last_value")} = greatest(${c(SEQUENCES)}.${c("last_value")}, ${c("copied_value")})`;
};

const retireTable = (
	dialect: SqlDialect,
	table: string,
	copy: string | null,
): StepStatement[] => [
	...(copy === null
		? []
		: [
				{
					sql: copy,
					done: (query: QueryFn) => tableGone(query, dialect, table),
				},
			]),
	{
		sql: `drop table ${q(dialect, table)}`,
		done: (query) => tableGone(query, dialect, table),
	},
];

const statementsFor = (dialect: SqlDialect): StepStatement[] => [
	...retireTable(
		dialect,
		EVENT_SEQUENCES,
		copySql(
			dialect,
			EVENT_SEQUENCES,
			dialect === "postgres"
				? `'event:' || "object_type"`
				: "concat('event:', `object_type`)",
			"object_id",
			"last_sequence",
		),
	),
	...retireTable(
		dialect,
		INVOICE_SEQUENCES,
		copySql(
			dialect,
			INVOICE_SEQUENCES,
			"'invoice_number'",
			"prefix",
			"last_value",
		),
	),
	...(dialect === "mysql"
		? SESSION_EVENT_TRIGGERS.map((trigger): StepStatement => ({
				sql: `drop trigger \`${trigger}\``,
				done: async (query) => !(await mysqlTriggerExists(query, trigger)),
			}))
		: []),
	...retireTable(dialect, SESSION_EVENTS, null),
	{
		sql: `delete from ${q(dialect, REGISTRY)} where ${q(dialect, "table_name")} in (${RETIRED_TABLES.map((table) => `'${table}'`).join(", ")})`,
		done: (query) => registryClean(query, dialect),
	},
	...(dialect === "mysql"
		? [
				{
					sql: `alter table \`agent_authorization_policies\` drop check \`${MAX_AMOUNT_CHECK}\``,
					done: async (query: QueryFn) =>
						!(await mysqlCheckExists(
							query,
							"agent_authorization_policies",
							MAX_AMOUNT_CHECK,
						)),
				},
			]
		: []),
	...RETIRED_COLUMNS.map((retired): StepStatement => ({
		sql: `alter table ${q(dialect, retired.table)} drop column ${q(dialect, retired.column)}`,
		done: async (query) => !(await columnExists(query, dialect, retired)),
	})),
];

export const schemaCleanup: MigrationStep = {
	id: "2026-11-28-10-schema-cleanup",
	position: "after_diff",
	tables: [SEQUENCES, "customers", "agent_authorization_policies"],
	retires: RETIRED_TABLES,
	retiresColumns: RETIRED_COLUMNS,
	statements: statementsFor,
	isApplied: async (query, dialect) => {
		for (const table of RETIRED_TABLES) {
			if (!(await tableGone(query, dialect, table))) return false;
		}
		for (const retired of RETIRED_COLUMNS) {
			if (await columnExists(query, dialect, retired)) return false;
		}
		if (dialect === "mysql") {
			for (const trigger of SESSION_EVENT_TRIGGERS) {
				if (await mysqlTriggerExists(query, trigger)) return false;
			}
		}
		return registryClean(query, dialect);
	},
};

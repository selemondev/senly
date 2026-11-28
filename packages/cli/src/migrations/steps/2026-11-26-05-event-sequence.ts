import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepStatement } from "../step";

const EVENTS = "events";
const SEQUENCE_INDEX = "events_object_sequence_idx";

const schemaOf = (dialect: SqlDialect): string =>
	dialect === "postgres" ? "current_schema()" : "database()";

const countOf = async (query: QueryFn, sql: string): Promise<number> =>
	Number((await query(sql)).rows[0]?.total ?? 0);

const exists = async (query: QueryFn, sql: string): Promise<boolean> =>
	(await countOf(query, sql)) > 0;

const columnExists = (
	query: QueryFn,
	dialect: SqlDialect,
	table: string,
	column: string,
): Promise<boolean> =>
	exists(
		query,
		`select count(*) as total from information_schema.columns where table_schema = ${schemaOf(dialect)} and table_name = '${table}' and column_name = '${column}'`,
	);

const indexExists = (
	query: QueryFn,
	dialect: SqlDialect,
	table: string,
	name: string,
): Promise<boolean> =>
	exists(
		query,
		dialect === "postgres"
			? `select count(*) as total from pg_indexes where schemaname = current_schema() and tablename = '${table}' and indexname = '${name}'`
			: `select count(*) as total from information_schema.statistics where table_schema = database() and table_name = '${table}' and index_name = '${name}'`,
	);

const statementsFor = (dialect: SqlDialect): StepStatement[] => [
	{
		sql:
			dialect === "postgres"
				? `alter table "${EVENTS}" add column "sequence" integer`
				: `alter table \`${EVENTS}\` add column \`sequence\` integer`,
		done: (query) => columnExists(query, dialect, EVENTS, "sequence"),
	},
	{
		sql:
			dialect === "postgres"
				? `create unique index "${SEQUENCE_INDEX}" on "${EVENTS}" ("object_type", "object_id", "sequence") where "sequence" is not null`
				: `create unique index \`${SEQUENCE_INDEX}\` on \`${EVENTS}\` (\`object_type\`, \`object_id\`, \`sequence\`)`,
		done: (query) => indexExists(query, dialect, EVENTS, SEQUENCE_INDEX),
	},
];

export const eventSequence: MigrationStep = {
	id: "2026-11-26-05-event-sequence",
	position: "before_diff",
	tables: [EVENTS],
	statements: statementsFor,
	isApplied: async (query, dialect) =>
		(await columnExists(query, dialect, EVENTS, "sequence")) &&
		(await indexExists(query, dialect, EVENTS, SEQUENCE_INDEX)),
};

import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepStatement } from "../step";

const EVENTS = "events";
const EVENT_OBJECT_SEQUENCES = "event_object_sequences";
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

const tableExists = (
	query: QueryFn,
	dialect: SqlDialect,
	table: string,
): Promise<boolean> =>
	exists(
		query,
		`select count(*) as total from information_schema.tables where table_schema = ${schemaOf(dialect)} and table_name = '${table}'`,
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

const createSequencesTableSql = (dialect: SqlDialect): string =>
	dialect === "postgres"
		? `create table "${EVENT_OBJECT_SEQUENCES}" ("object_type" varchar(50) collate pg_catalog.ucs_basic not null, "object_id" varchar(255) collate pg_catalog.ucs_basic not null, "last_sequence" integer not null default 0, primary key ("object_type", "object_id"), constraint "event_object_sequences_last_sequence_check" check ("last_sequence" >= 0))`
		: `create table \`${EVENT_OBJECT_SEQUENCES}\` (\`object_type\` varchar(50) character set utf8mb4 collate utf8mb4_0900_bin not null, \`object_id\` varchar(255) character set utf8mb4 collate utf8mb4_0900_bin not null, \`last_sequence\` integer not null default 0, primary key (\`object_type\`, \`object_id\`), constraint \`event_object_sequences_last_sequence_check\` check (\`last_sequence\` >= 0), constraint \`senly_domain_e62c3697\` check (\`object_type\` is null or locate(char(0), \`object_type\`) = 0), constraint \`senly_domain_d5309cd8\` check (\`object_id\` is null or locate(char(0), \`object_id\`) = 0)) engine=InnoDB row_format=DYNAMIC default character set=utf8mb4 collate=utf8mb4_0900_bin`;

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
	{
		sql: createSequencesTableSql(dialect),
		done: (query) => tableExists(query, dialect, EVENT_OBJECT_SEQUENCES),
	},
];

export const eventSequence: MigrationStep = {
	id: "2026-11-26-05-event-sequence",
	position: "before_diff",
	tables: [EVENTS, EVENT_OBJECT_SEQUENCES],
	statements: statementsFor,
	isApplied: async (query, dialect) =>
		(await columnExists(query, dialect, EVENTS, "sequence")) &&
		(await indexExists(query, dialect, EVENTS, SEQUENCE_INDEX)) &&
		(await tableExists(query, dialect, EVENT_OBJECT_SEQUENCES)),
};

import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepStatement } from "../step";

const REFUNDS = "refunds";
const PAYOUTS = "payouts";
const ENUM_NAME = "provider_request_status";
const REFUND_REFERENCE_IDX = "refunds_reference_idx";
const STATUSES = [
	"not_sent",
	"sent",
	"outcome_unknown",
	"answered",
	"exhausted",
] as const;
const STATUS_LIST = STATUSES.map((status) => `'${status}'`).join(", ");
const PG_STRING = "collate pg_catalog.ucs_basic";
const MYSQL_STRING = "character set utf8mb4 collate utf8mb4_0900_bin";

const schemaOf = (dialect: SqlDialect): string =>
	dialect === "postgres" ? "current_schema()" : "database()";

const quote = (dialect: SqlDialect, name: string): string =>
	dialect === "postgres" ? `"${name}"` : `\`${name}\``;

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

const hasNotSentDefault = (
	query: QueryFn,
	dialect: SqlDialect,
	table: string,
): Promise<boolean> =>
	exists(
		query,
		dialect === "postgres"
			? `select count(*) as total from information_schema.columns where table_schema = current_schema() and table_name = '${table}' and column_name = 'send_status' and column_default like '''not_sent''%'`
			: `select count(*) as total from information_schema.columns where table_schema = database() and table_name = '${table}' and column_name = 'send_status' and column_default = 'not_sent'`,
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

const timeCheck = (
	dialect: SqlDialect,
	name: string,
	column: string,
): string =>
	dialect === "postgres"
		? `add constraint "${name}" check ("${column}" is null or (isfinite("${column}") and "${column}" >= '1000-01-01 00:00:00.000000+00' and "${column}" <= '9999-12-31 23:59:59.499999+00'))`
		: `add constraint \`${name}\` check (\`${column}\` is null or (\`${column}\` >= '1000-01-01 00:00:00.000000' and \`${column}\` <= '9999-12-31 23:59:59.499999'))`;

const refundColumnsSql = (dialect: SqlDialect): string =>
	dialect === "postgres"
		? `alter table "${REFUNDS}" add column "reference" varchar(100) ${PG_STRING}, add column "send_status" "${ENUM_NAME}" not null default 'answered', add column "sent_at" timestamp(6) with time zone, ${timeCheck("postgres", "senly_domain_cae93f1c", "sent_at")}`
		: `alter table \`${REFUNDS}\` add column \`reference\` varchar(100) ${MYSQL_STRING}, add column \`send_status\` enum(${STATUS_LIST}) not null default 'answered', add column \`sent_at\` datetime(6), add constraint \`senly_enum_refunds_send_status\` check (\`send_status\` in (${STATUS_LIST})), add constraint \`senly_domain_3e969faa\` check (\`reference\` is null or locate(char(0), \`reference\`) = 0), ${timeCheck("mysql", "senly_domain_cae93f1c", "sent_at")}`;

const payoutColumnsSql = (dialect: SqlDialect): string =>
	dialect === "postgres"
		? `alter table "${PAYOUTS}" add column "send_status" "${ENUM_NAME}" not null default 'answered', add column "sent_at" timestamp(6) with time zone, ${timeCheck("postgres", "senly_domain_094d6910", "sent_at")}`
		: `alter table \`${PAYOUTS}\` add column \`send_status\` enum(${STATUS_LIST}) not null default 'answered', add column \`sent_at\` datetime(6), add constraint \`senly_enum_payouts_send_status\` check (\`send_status\` in (${STATUS_LIST})), ${timeCheck("mysql", "senly_domain_094d6910", "sent_at")}`;

const isOutcomeUnknownExpr = (dialect: SqlDialect): string =>
	dialect === "postgres"
		? `(jsonb_typeof("provider_metadata") = 'object' and ((jsonb_typeof("provider_metadata"->'initiation_outcome') = 'string' and "provider_metadata"->>'initiation_outcome' = 'unknown') or (jsonb_typeof("provider_metadata"->'initiation_outcome') = 'object' and "provider_metadata"->'initiation_outcome'->>'status' = 'unknown')))`
		: `(json_type(\`provider_metadata\`) collate utf8mb4_0900_bin = 'OBJECT' and ((json_type(json_extract(\`provider_metadata\`, '$.initiation_outcome')) collate utf8mb4_0900_bin = 'STRING' and json_unquote(json_extract(\`provider_metadata\`, '$.initiation_outcome')) collate utf8mb4_0900_bin = 'unknown') or (json_type(json_extract(\`provider_metadata\`, '$.initiation_outcome')) collate utf8mb4_0900_bin = 'OBJECT' and json_unquote(json_extract(\`provider_metadata\`, '$.initiation_outcome.status')) collate utf8mb4_0900_bin = 'unknown')))`;

const jsonEpochMsExpr = (dialect: SqlDialect, key: string): string =>
	dialect === "postgres"
		? `case when jsonb_typeof("provider_metadata") = 'object' and jsonb_typeof("provider_metadata"->'${key}') = 'number' then ("provider_metadata"->>'${key}')::double precision else null end`
		: `case when json_type(\`provider_metadata\`) collate utf8mb4_0900_bin = 'OBJECT' and json_type(json_extract(\`provider_metadata\`, '$.${key}')) collate utf8mb4_0900_bin in ('INTEGER', 'UNSIGNED INTEGER', 'DOUBLE', 'DECIMAL') then cast(json_extract(\`provider_metadata\`, '$.${key}') as decimal(20, 3)) else null end`;

const epochMsToTimestamp = (dialect: SqlDialect, msExpr: string): string =>
	dialect === "postgres"
		? `case when (${msExpr}) is not null then to_timestamp((${msExpr}) / 1000.0) else null end`
		: `case when (${msExpr}) is not null then timestampadd(microsecond, round((${msExpr}) * 1000), timestamp '1970-01-01 00:00:00.000000') else null end`;

const refundBackfillSql = (dialect: SqlDialect): string => {
	const outcomeUnknown = isOutcomeUnknownExpr(dialect);
	const requestedMs = jsonEpochMsExpr(dialect, "reversal_requested_at_ms");
	const sentAtExpr = epochMsToTimestamp(dialect, requestedMs);
	const statusCase = `case when ${quote(dialect, "provider_reference")} is not null then 'answered' when ${outcomeUnknown} then 'outcome_unknown' when (${requestedMs}) is not null then 'sent' else 'not_sent' end`;
	const statusExpr =
		dialect === "postgres" ? `(${statusCase})::"${ENUM_NAME}"` : statusCase;
	const refExpr =
		dialect === "postgres" ? `'ref_' || "id"::text` : "concat('ref_', `id`)";
	const q = (name: string) => quote(dialect, name);
	return `update ${q(REFUNDS)} set ${q("reference")} = coalesce(${q("reference")}, ${refExpr}), ${q("send_status")} = ${statusExpr}, ${q("sent_at")} = coalesce(${q("sent_at")}, ${sentAtExpr}) where ${q("status")} <> 'SUCCEEDED' and ${q("reference")} is null`;
};

const payoutLegacyEvidenceExpr = (dialect: SqlDialect): string => {
	const outcomeUnknown = isOutcomeUnknownExpr(dialect);
	const requestedMs = jsonEpochMsExpr(dialect, "payout_requested_at_ms");
	const q = (name: string) => quote(dialect, name);
	return `(${q("conversation_id")} is not null or ${q("provider_reference")} is not null or ${outcomeUnknown} or (${requestedMs}) is not null)`;
};

const payoutExpectedStatusExpr = (dialect: SqlDialect): string => {
	const outcomeUnknown = isOutcomeUnknownExpr(dialect);
	const requestedMs = jsonEpochMsExpr(dialect, "payout_requested_at_ms");
	const q = (name: string) => quote(dialect, name);
	const statusCase = `case when ${q("conversation_id")} is not null or ${q("provider_reference")} is not null then 'answered' when ${outcomeUnknown} then 'outcome_unknown' when (${requestedMs}) is not null then 'sent' else 'not_sent' end`;
	return dialect === "postgres"
		? `(${statusCase})::"${ENUM_NAME}"`
		: statusCase;
};

const payoutExpectedSentAtExpr = (dialect: SqlDialect): string =>
	epochMsToTimestamp(
		dialect,
		jsonEpochMsExpr(dialect, "payout_requested_at_ms"),
	);

const payoutNeedsStatusBackfillExpr = (dialect: SqlDialect): string => {
	const q = (name: string) => quote(dialect, name);
	const legacyEvidence = payoutLegacyEvidenceExpr(dialect);
	const placeholderAnswered = `(${q("send_status")} = 'answered' and ${q("sent_at")} is null and ${q("conversation_id")} is null and ${q("provider_reference")} is null)`;
	const unsentWithLegacyEvidence = `(${q("send_status")} = 'not_sent' and ${q("sent_at")} is null and ${legacyEvidence})`;
	return `(${placeholderAnswered} or ${unsentWithLegacyEvidence})`;
};

const payoutBackfillCond = (dialect: SqlDialect): string => {
	const q = (name: string) => quote(dialect, name);
	const requestedMs = jsonEpochMsExpr(dialect, "payout_requested_at_ms");
	return `${q("status")} <> 'SUCCEEDED' and (${payoutNeedsStatusBackfillExpr(dialect)} or (${q("sent_at")} is null and (${requestedMs}) is not null))`;
};

const payoutBackfillSql = (dialect: SqlDialect): string => {
	const q = (name: string) => quote(dialect, name);
	const statusUpdate = `case when ${payoutNeedsStatusBackfillExpr(dialect)} then ${payoutExpectedStatusExpr(dialect)} else ${q("send_status")} end`;
	return `update ${q(PAYOUTS)} set ${q("send_status")} = ${statusUpdate}, ${q("sent_at")} = coalesce(${q("sent_at")}, ${payoutExpectedSentAtExpr(dialect)}) where ${payoutBackfillCond(dialect)}`;
};

const refundBackfillDone = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<boolean> => {
	if (!(await columnExists(query, dialect, REFUNDS, "reference"))) return false;
	const q = (name: string) => quote(dialect, name);
	return (
		(await countOf(
			query,
			`select count(*) as total from ${q(REFUNDS)} where ${q("status")} <> 'SUCCEEDED' and ${q("reference")} is null`,
		)) === 0
	);
};

const payoutBackfillDone = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<boolean> => {
	if (!(await columnExists(query, dialect, PAYOUTS, "send_status"))) {
		return false;
	}
	const q = (name: string) => quote(dialect, name);
	return (
		(await countOf(
			query,
			`select count(*) as total from ${q(PAYOUTS)} where ${payoutBackfillCond(dialect)}`,
		)) === 0
	);
};

const statementsFor = (dialect: SqlDialect): StepStatement[] => {
	const statements: StepStatement[] = [];
	if (dialect === "postgres") {
		statements.push({
			sql: `create type "${ENUM_NAME}" as enum (${STATUS_LIST})`,
			done: async (query) =>
				(await columnExists(query, "postgres", REFUNDS, "send_status")) ||
				(await exists(
					query,
					`select count(*) as total from pg_type where typname = '${ENUM_NAME}' and typnamespace = to_regnamespace(current_schema())::oid`,
				)),
		});
	}
	statements.push(
		{
			sql: refundColumnsSql(dialect),
			done: (query) => columnExists(query, dialect, REFUNDS, "send_status"),
		},
		{
			sql:
				dialect === "postgres"
					? `alter table "${REFUNDS}" alter column "send_status" set default 'not_sent'`
					: `alter table \`${REFUNDS}\` alter column \`send_status\` set default 'not_sent'`,
			done: (query) => hasNotSentDefault(query, dialect, REFUNDS),
		},
		{
			sql: refundBackfillSql(dialect),
			done: (query) => refundBackfillDone(query, dialect),
		},
		{
			sql:
				dialect === "postgres"
					? `create unique index "${REFUND_REFERENCE_IDX}" on "${REFUNDS}" ("reference") where "reference" is not null`
					: `create unique index \`${REFUND_REFERENCE_IDX}\` on \`${REFUNDS}\` (\`reference\`)`,
			done: (query) =>
				indexExists(query, dialect, REFUNDS, REFUND_REFERENCE_IDX),
		},
		{
			sql: payoutColumnsSql(dialect),
			done: (query) => columnExists(query, dialect, PAYOUTS, "send_status"),
		},
		{
			sql:
				dialect === "postgres"
					? `alter table "${PAYOUTS}" alter column "send_status" set default 'not_sent'`
					: `alter table \`${PAYOUTS}\` alter column \`send_status\` set default 'not_sent'`,
			done: (query) => hasNotSentDefault(query, dialect, PAYOUTS),
		},
		{
			sql: payoutBackfillSql(dialect),
			done: (query) => payoutBackfillDone(query, dialect),
		},
	);
	return statements;
};

export const providerRequestColumns: MigrationStep = {
	id: "2026-11-26-04-provider-request-columns",
	position: "before_diff",
	tables: [REFUNDS, PAYOUTS],
	statements: statementsFor,
	isApplied: async (query, dialect) =>
		(await columnExists(query, dialect, REFUNDS, "send_status")) &&
		(await hasNotSentDefault(query, dialect, REFUNDS)) &&
		(await indexExists(query, dialect, REFUNDS, REFUND_REFERENCE_IDX)) &&
		(await refundBackfillDone(query, dialect)) &&
		(await columnExists(query, dialect, PAYOUTS, "send_status")) &&
		(await hasNotSentDefault(query, dialect, PAYOUTS)) &&
		(await payoutBackfillDone(query, dialect)),
};

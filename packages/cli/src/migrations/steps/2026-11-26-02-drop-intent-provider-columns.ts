import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepStatement } from "../step";

const INTENTS = "payment_intents";
const ATTEMPTS = "payment_attempts";
const OLD_UNIQUE = "payment_intent_provider_transaction_idx";
const DROPPED_COLUMNS = [
	"phone_number",
	"payment_provider",
	"provider_transaction_id",
	"provider_metadata",
	"last_error",
] as const;

const MYSQL_DROPPED_CHECKS = [
	"senly_domain_4f8b2fc0",
	"senly_domain_65af5bfe",
	"senly_domain_2132bc0c",
] as const;

const schemaOf = (dialect: SqlDialect): string =>
	dialect === "postgres" ? "current_schema()" : "database()";

const quote = (dialect: SqlDialect, name: string): string =>
	dialect === "postgres" ? `"${name}"` : `\`${name}\``;

const countOf = async (query: QueryFn, sql: string): Promise<number> =>
	Number((await query(sql)).rows[0]?.total ?? 0);

const pgObject = (expr: string): string =>
	`case when jsonb_typeof(${expr}) = 'object' then ${expr} else '{}'::jsonb end`;

const mysqlObject = (expr: string): string =>
	`case when json_type(${expr}) collate utf8mb4_0900_bin = 'OBJECT' then ${expr} else json_object() end`;

const mysqlJsonPath = (keyExpr: string): string =>
	`concat('$."', replace(replace(${keyExpr}, '\\\\', '\\\\\\\\'), '"', '\\\\"'), '"')`;

const anyLegacyColumnExists = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<boolean> => {
	const list = DROPPED_COLUMNS.map((column) => `'${column}'`).join(", ");
	return (
		(await countOf(
			query,
			`select count(*) as total from information_schema.columns where table_schema = ${schemaOf(dialect)} and table_name = '${INTENTS}' and column_name in (${list})`,
		)) > 0
	);
};

const hasLastErrorExpr = (dialect: SqlDialect): string =>
	dialect === "postgres"
		? `(i."last_error" is not null and jsonb_typeof(i."last_error") <> 'null')`
		: `(i.\`last_error\` is not null and json_type(i.\`last_error\`) collate utf8mb4_0900_bin <> 'NULL')`;

const hasNonEmptyMetadataExpr = (dialect: SqlDialect): string =>
	dialect === "postgres"
		? `(jsonb_typeof(i."provider_metadata") = 'object' and i."provider_metadata" <> '{}'::jsonb)`
		: `(json_type(i.\`provider_metadata\`) collate utf8mb4_0900_bin = 'OBJECT' and json_length(i.\`provider_metadata\`) > 0)`;

const needsBackfillAttempt = (dialect: SqlDialect): string => {
	const q = (name: string) => quote(dialect, name);
	return `i.${q("latest_attempt_id")} is null and (i.${q("status")} = 'SUCCEEDED' or i.${q("provider_transaction_id")} is not null or ${hasNonEmptyMetadataExpr(dialect)} or ${hasLastErrorExpr(dialect)})`;
};

const backfillMissingAttemptsSql = (dialect: SqlDialect): string => {
	const q = (name: string) => quote(dialect, name);
	const mysqlCheckout =
		"nullif(case when json_type(json_extract(i.`provider_metadata`, '$.checkout_request_id')) collate utf8mb4_0900_bin = 'STRING' then json_unquote(json_extract(i.`provider_metadata`, '$.checkout_request_id')) collate utf8mb4_0900_bin else null end, '')";
	const isUnsolicited =
		dialect === "postgres"
			? `i."status" = 'SUCCEEDED' and i."provider_transaction_id" is not null and nullif(case when jsonb_typeof(i."provider_metadata"->'checkout_request_id') = 'string' then i."provider_metadata"->>'checkout_request_id' else null end, '') is null`
			: `i.\`status\` = 'SUCCEEDED' and i.\`provider_transaction_id\` is not null and ${mysqlCheckout} is null`;
	const rawExpr =
		dialect === "postgres"
			? pgObject('i."provider_metadata"')
			: mysqlObject("i.`provider_metadata`");
	const lastErrorExpr = `case when ${hasLastErrorExpr(dialect)} then i.${q("last_error")} else null end`;
	const assetIdExpr =
		dialect === "postgres" ? `i."currency"::text` : "i.`currency`";
	const providerRefExpr = `case when i.${q("provider_transaction_id")} is not null and not exists (select 1 from ${q(ATTEMPTS)} existing where existing.${q("provider")} = i.${q("payment_provider")} and existing.${q("provider_reference")} = i.${q("provider_transaction_id")}) then i.${q("provider_transaction_id")} else null end`;
	const flowCase = `case when ${isUnsolicited} then 'UNSOLICITED' else 'PUSH_PROMPT' end`;
	const flowExpr =
		dialect === "postgres" ? `(${flowCase})::"payment_attempt_flow"` : flowCase;
	const statusCase = `case i.${q("status")} when 'SUCCEEDED' then 'SUCCEEDED' when 'FAILED' then 'FAILED' when 'CANCELED' then 'SUPERSEDED' when 'PROCESSING' then case when i.${q("provider_transaction_id")} is not null then 'PENDING' else 'STARTED' end when 'REQUIRES_CONFIRMATION' then case when ${hasLastErrorExpr(dialect)} then 'FAILED' else 'STARTED' end else 'STARTED' end`;
	const statusExpr =
		dialect === "postgres"
			? `(${statusCase})::"payment_attempt_status"`
			: statusCase;
	const receivedExpr = `case when i.${q("status")} = 'SUCCEEDED' then i.${q("amount")} else 0 end`;
	const cols = [
		"id",
		"payment_intent_id",
		"provider",
		"network",
		"account",
		"flow",
		"status",
		"reference",
		"provider_reference",
		"payer_type",
		"payer_identifier",
		"amount",
		"currency",
		"asset_id",
		"asset_symbol",
		"asset_decimals",
		"asset_unit",
		"asset_amount",
		"asset_amount_received",
		"last_error",
		"raw",
		"reconciliation_required_at",
		"created_at",
		"updated_at",
	]
		.map(q)
		.join(", ");
	const values = [
		`i.${q("id")}`,
		`i.${q("id")}`,
		`i.${q("payment_provider")}`,
		"'mpesa'",
		"''",
		flowExpr,
		statusExpr,
		dialect === "postgres" ? `'pi_' || i."id"::text` : "concat('pi_', i.`id`)",
		providerRefExpr,
		"'phone'",
		`i.${q("phone_number")}`,
		`i.${q("amount")}`,
		`i.${q("currency")}`,
		assetIdExpr,
		assetIdExpr,
		"2",
		assetIdExpr,
		`i.${q("amount")}`,
		receivedExpr,
		lastErrorExpr,
		rawExpr,
		`i.${q("reconciliation_required_at")}`,
		`i.${q("created_at")}`,
		`i.${q("updated_at")}`,
	].join(", ");
	return `insert into ${q(ATTEMPTS)} (${cols}) select ${values} from ${q(INTENTS)} i where ${needsBackfillAttempt(dialect)} and not exists (select 1 from ${q(ATTEMPTS)} a where a.${q("payment_intent_id")} = i.${q("id")} or a.${q("id")} = i.${q("id")})`;
};

const linkBackfilledAttemptsSql = (dialect: SqlDialect): string =>
	dialect === "postgres"
		? `update "${INTENTS}" as i set "latest_attempt_id" = a."id" from (select distinct on ("payment_intent_id") "id", "payment_intent_id" from "${ATTEMPTS}" order by "payment_intent_id", "created_at" desc, "id" desc) as a where a."payment_intent_id" = i."id" and i."latest_attempt_id" is null`
		: `update \`${INTENTS}\` as i join (select a1.\`id\`, a1.\`payment_intent_id\` from \`${ATTEMPTS}\` as a1 where not exists (select 1 from \`${ATTEMPTS}\` as a2 where a2.\`payment_intent_id\` = a1.\`payment_intent_id\` and (a2.\`created_at\` > a1.\`created_at\` or (a2.\`created_at\` = a1.\`created_at\` and a2.\`id\` > a1.\`id\`)))) as a on a.\`payment_intent_id\` = i.\`id\` set i.\`latest_attempt_id\` = a.\`id\` where i.\`latest_attempt_id\` is null`;

const mysqlMissingRawKeyCond = (): string => {
	const rawObj = mysqlObject("a.`raw`");
	const keyPath = mysqlJsonPath("jt.k");
	return `(json_type(i.\`provider_metadata\`) collate utf8mb4_0900_bin = 'OBJECT' and exists (select 1 from json_table(json_keys(i.\`provider_metadata\`), '$[*]' columns (k varchar(255) character set utf8mb4 collate utf8mb4_0900_bin path '$')) as jt where json_contains_path(${rawObj}, 'one', ${keyPath}) = 0))`;
};

const mergeAttemptMetadataSql = (dialect: SqlDialect): string => {
	if (dialect === "postgres") {
		const rawObj = pgObject('a."raw"');
		const lastErrorMissing = `((a."last_error" is null or jsonb_typeof(a."last_error") = 'null') and ${hasLastErrorExpr("postgres")})`;
		return `update "${ATTEMPTS}" as a set "raw" = case when jsonb_typeof(i."provider_metadata") = 'object' then i."provider_metadata" || ${rawObj} else a."raw" end, "payer_identifier" = coalesce(a."payer_identifier", i."phone_number"), "last_error" = case when ${lastErrorMissing} then i."last_error" else a."last_error" end from "${INTENTS}" as i where i."latest_attempt_id" = a."id" and ((jsonb_typeof(i."provider_metadata") = 'object' and exists (select 1 from jsonb_each(i."provider_metadata") as kv where not (${rawObj} ? kv.key))) or (a."payer_identifier" is null and i."phone_number" is not null) or ${lastErrorMissing})`;
	}
	const rawObj = mysqlObject("a.`raw`");
	const keyPath = mysqlJsonPath("jt.k");
	const mergedRaw = `coalesce((select json_objectagg(entries.k, entries.v) from (select jt.k as k, json_extract(${rawObj}, ${keyPath}) as v from json_table(json_keys(${rawObj}), '$[*]' columns (k varchar(255) character set utf8mb4 collate utf8mb4_0900_bin path '$')) as jt union all select jt.k as k, json_extract(i.\`provider_metadata\`, ${keyPath}) as v from json_table(json_keys(i.\`provider_metadata\`), '$[*]' columns (k varchar(255) character set utf8mb4 collate utf8mb4_0900_bin path '$')) as jt where json_contains_path(${rawObj}, 'one', ${keyPath}) = 0) as entries), ${rawObj})`;
	const lastErrorMissing = `((a.\`last_error\` is null or json_type(a.\`last_error\`) collate utf8mb4_0900_bin = 'NULL') and ${hasLastErrorExpr("mysql")})`;
	return `update \`${ATTEMPTS}\` as a join \`${INTENTS}\` as i on i.\`latest_attempt_id\` = a.\`id\` set a.\`raw\` = case when ${mysqlMissingRawKeyCond()} then ${mergedRaw} else a.\`raw\` end, a.\`payer_identifier\` = coalesce(a.\`payer_identifier\`, i.\`phone_number\`), a.\`last_error\` = case when ${lastErrorMissing} then i.\`last_error\` else a.\`last_error\` end where ${mysqlMissingRawKeyCond()} or (a.\`payer_identifier\` is null and i.\`phone_number\` is not null) or ${lastErrorMissing}`;
};

const mergeAttemptMetadataDone = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<boolean> => {
	if (!(await anyLegacyColumnExists(query, dialect))) return true;
	if (dialect === "postgres") {
		const rawObj = pgObject('a."raw"');
		const lastErrorMissing = `((a."last_error" is null or jsonb_typeof(a."last_error") = 'null') and ${hasLastErrorExpr("postgres")})`;
		return (
			(await countOf(
				query,
				`select count(*) as total from "${ATTEMPTS}" as a join "${INTENTS}" as i on i."latest_attempt_id" = a."id" where (jsonb_typeof(i."provider_metadata") = 'object' and exists (select 1 from jsonb_each(i."provider_metadata") as kv where not (${rawObj} ? kv.key))) or (a."payer_identifier" is null and i."phone_number" is not null) or ${lastErrorMissing}`,
			)) === 0
		);
	}
	const lastErrorMissing = `((a.\`last_error\` is null or json_type(a.\`last_error\`) collate utf8mb4_0900_bin = 'NULL') and ${hasLastErrorExpr("mysql")})`;
	return (
		(await countOf(
			query,
			`select count(*) as total from \`${ATTEMPTS}\` as a join \`${INTENTS}\` as i on i.\`latest_attempt_id\` = a.\`id\` where ${mysqlMissingRawKeyCond()} or (a.\`payer_identifier\` is null and i.\`phone_number\` is not null) or ${lastErrorMissing}`,
		)) === 0
	);
};

const preserveUnconfirmedPayerCond = (dialect: SqlDialect): string => {
	if (dialect === "postgres") {
		const metaObj = pgObject('"metadata"');
		return `"status" <> 'SUCCEEDED' and "latest_attempt_id" is null and ((${metaObj} ->> '_senly_phone_number') is null or (${metaObj} ->> '_senly_provider') is null)`;
	}
	const metaObj = mysqlObject("`metadata`");
	return `\`status\` <> 'SUCCEEDED' and \`latest_attempt_id\` is null and (coalesce(json_type(json_extract(${metaObj}, '$._senly_phone_number')) collate utf8mb4_0900_bin, '') <> 'STRING' or coalesce(json_type(json_extract(${metaObj}, '$._senly_provider')) collate utf8mb4_0900_bin, '') <> 'STRING')`;
};

const preserveUnconfirmedPayerSql = (dialect: SqlDialect): string => {
	if (dialect === "postgres") {
		const metaObj = pgObject('"metadata"');
		return `update "${INTENTS}" set "metadata" = ${metaObj} || jsonb_build_object('_senly_phone_number', "phone_number", '_senly_provider', "payment_provider") where ${preserveUnconfirmedPayerCond("postgres")}`;
	}
	const metaObj = mysqlObject("`metadata`");
	return `update \`${INTENTS}\` set \`metadata\` = json_set(${metaObj}, '$._senly_phone_number', \`phone_number\`, '$._senly_provider', \`payment_provider\`) where ${preserveUnconfirmedPayerCond("mysql")}`;
};

const preserveUnconfirmedPayerDone = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<boolean> => {
	if (!(await anyLegacyColumnExists(query, dialect))) return true;
	const sql =
		dialect === "postgres"
			? `select count(*) as total from "${INTENTS}" where ${preserveUnconfirmedPayerCond("postgres")}`
			: `select count(*) as total from \`${INTENTS}\` where ${preserveUnconfirmedPayerCond("mysql")}`;
	return (await countOf(query, sql)) === 0;
};

const dropColumnsSql = (dialect: SqlDialect): string => {
	if (dialect === "postgres") {
		const drops = DROPPED_COLUMNS.map(
			(column) => `drop column if exists "${column}"`,
		).join(", ");
		return `alter table "${INTENTS}" ${drops}`;
	}
	const drops = [
		`drop index \`${OLD_UNIQUE}\``,
		...MYSQL_DROPPED_CHECKS.map((check) => `drop check \`${check}\``),
		...DROPPED_COLUMNS.map((column) => `drop column \`${column}\``),
	].join(", ");
	return `alter table \`${INTENTS}\` ${drops}`;
};

const statementsFor = (dialect: SqlDialect): StepStatement[] => {
	const q = (name: string) => quote(dialect, name);
	return [
		{
			sql: backfillMissingAttemptsSql(dialect),
			done: async (query) =>
				!(await anyLegacyColumnExists(query, dialect)) ||
				(await countOf(
					query,
					`select count(*) as total from ${q(INTENTS)} i where ${needsBackfillAttempt(dialect)} and not exists (select 1 from ${q(ATTEMPTS)} a where a.${q("payment_intent_id")} = i.${q("id")} or a.${q("id")} = i.${q("id")})`,
				)) === 0,
		},
		{
			sql: linkBackfilledAttemptsSql(dialect),
			done: async (query) =>
				(await countOf(
					query,
					`select count(*) as total from ${q(INTENTS)} i where i.${q("latest_attempt_id")} is null and exists (select 1 from ${q(ATTEMPTS)} a where a.${q("payment_intent_id")} = i.${q("id")})`,
				)) === 0,
		},
		{
			sql: mergeAttemptMetadataSql(dialect),
			done: (query) => mergeAttemptMetadataDone(query, dialect),
		},
		{
			sql: preserveUnconfirmedPayerSql(dialect),
			done: (query) => preserveUnconfirmedPayerDone(query, dialect),
		},
		{
			sql: dropColumnsSql(dialect),
			done: async (query) => !(await anyLegacyColumnExists(query, dialect)),
		},
	];
};

export const dropIntentProviderColumns: MigrationStep = {
	id: "2026-11-26-02-drop-intent-provider-columns",
	position: "before_diff",
	tables: [INTENTS, ATTEMPTS],
	statements: statementsFor,
	isApplied: async (query, dialect) =>
		!(await anyLegacyColumnExists(query, dialect)),
};

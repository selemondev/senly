import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepStatement, StepWindow } from "../step";

const RECEIPTS = "payment_receipts";
const OLD_UNIQUE = "payment_receipts_provider_transaction_idx";
const NEW_UNIQUE = "payment_receipts_provider_network_receipt_idx";
const NETWORK = "mpesa";
const STATUSES = [
	"DETECTED",
	"FINAL",
	"HELD",
	"SETTLED",
	"NEEDS_REVIEW",
	"UNMATCHED",
	"IGNORED",
	"DROPPED",
] as const;
const STATUS_LIST = STATUSES.map((status) => `'${status}'`).join(", ");
const MYSQL_STRING = "character set utf8mb4 collate utf8mb4_0900_bin";
const PG_STRING = "collate pg_catalog.ucs_basic";

const REQUIRED = [
	[
		"status",
		{ postgres: `"payment_receipt_status"`, mysql: `enum(${STATUS_LIST})` },
	],
	["status_changes", { postgres: "jsonb", mysql: "json" }],
	[
		"network",
		{
			postgres: `varchar(64) ${PG_STRING}`,
			mysql: `varchar(64) ${MYSQL_STRING}`,
		},
	],
	[
		"asset_id",
		{
			postgres: `varchar(128) ${PG_STRING}`,
			mysql: `varchar(128) ${MYSQL_STRING}`,
		},
	],
	["asset_amount", { postgres: "decimal(38, 0)", mysql: "decimal(38, 0)" }],
	[
		"account",
		{
			postgres: `varchar(128) ${PG_STRING}`,
			mysql: `varchar(128) ${MYSQL_STRING}`,
		},
	],
	[
		"occurred_at",
		{ postgres: "timestamp(6) with time zone", mysql: "datetime(6)" },
	],
] as const;

const OPTIONAL = [
	[
		"payer_type",
		{
			postgres: `varchar(32) ${PG_STRING}`,
			mysql: `varchar(32) ${MYSQL_STRING}`,
		},
	],
	[
		"payer_identifier",
		{
			postgres: `varchar(255) ${PG_STRING}`,
			mysql: `varchar(255) ${MYSQL_STRING}`,
		},
	],
	[
		"payer_hash",
		{
			postgres: `varchar(64) ${PG_STRING}`,
			mysql: `varchar(64) ${MYSQL_STRING}`,
		},
	],
	[
		"settled_at",
		{ postgres: "timestamp(6) with time zone", mysql: "datetime(6)" },
	],
	[
		"review_reason",
		{
			postgres: `varchar(64) ${PG_STRING}`,
			mysql: `varchar(64) ${MYSQL_STRING}`,
		},
	],
	["raw", { postgres: "jsonb", mysql: "json" }],
] as const;

const STRING_CHECKS = [
	["senly_domain_7788e1e6", "network"],
	["senly_domain_ad80f56e", "asset_id"],
	["senly_domain_38975c28", "payer_type"],
	["senly_domain_4719953d", "payer_identifier"],
	["senly_domain_43f92bc4", "payer_hash"],
	["senly_domain_cbff87e5", "account"],
	["senly_domain_7178a567", "review_reason"],
] as const;

const TIME_CHECKS = [
	["senly_domain_bf50c3b8", "occurred_at"],
	["senly_domain_875dea44", "settled_at"],
] as const;

const schemaOf = (dialect: SqlDialect): string =>
	dialect === "postgres" ? "current_schema()" : "database()";

const exists = async (query: QueryFn, sql: string): Promise<boolean> =>
	Number((await query(sql)).rows[0]?.total ?? 0) > 0;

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

const statusRequired = (query: QueryFn, dialect: SqlDialect) =>
	exists(
		query,
		`select count(*) as total from information_schema.columns where table_schema = ${schemaOf(dialect)} and table_name = '${RECEIPTS}' and column_name = 'status' and is_nullable = 'NO'`,
	);

const indexExists = (
	query: QueryFn,
	dialect: SqlDialect,
	name: string,
): Promise<boolean> =>
	exists(
		query,
		dialect === "postgres"
			? `select count(*) as total from pg_indexes where schemaname = current_schema() and tablename = '${RECEIPTS}' and indexname = '${name}'`
			: `select count(*) as total from information_schema.statistics where table_schema = database() and table_name = '${RECEIPTS}' and index_name = '${name}'`,
	);

const quote = (dialect: SqlDialect, name: string): string =>
	dialect === "postgres" ? `"${name}"` : `\`${name}\``;

const columnsStatements = (dialect: SqlDialect): StepStatement[] => {
	const q = (name: string) => quote(dialect, name);
	const added = [...REQUIRED, ...OPTIONAL].map(
		([name, types]) => `add column ${q(name)} ${types[dialect]}`,
	);
	const timeCheck = (name: string, column: string) =>
		dialect === "postgres"
			? `add constraint "${name}" check ("${column}" is null or (isfinite("${column}") and "${column}" >= '1000-01-01 00:00:00.000000+00' and "${column}" <= '9999-12-31 23:59:59.499999+00'))`
			: `add constraint \`${name}\` check (\`${column}\` is null or (\`${column}\` >= '1000-01-01 00:00:00.000000' and \`${column}\` <= '9999-12-31 23:59:59.499999'))`;
	const checks =
		dialect === "postgres"
			? TIME_CHECKS.map(([name, column]) => timeCheck(name, column))
			: [
					`add constraint \`senly_enum_payment_receipts_status\` check (\`status\` in (${STATUS_LIST}))`,
					...STRING_CHECKS.map(
						([name, column]) =>
							`add constraint \`${name}\` check (\`${column}\` is null or locate(char(0), \`${column}\`) = 0)`,
					),
					...TIME_CHECKS.map(([name, column]) => timeCheck(name, column)),
				];
	const alter: StepStatement = {
		sql: `alter table ${q(RECEIPTS)} ${[...added, ...checks].join(", ")}`,
		done: (query) => columnExists(query, dialect, RECEIPTS, "status"),
	};
	if (dialect === "mysql") return [alter];
	return [
		{
			sql: `create type "payment_receipt_status" as enum (${STATUS_LIST})`,
			done: async (query) =>
				(await columnExists(query, dialect, RECEIPTS, "status")) ||
				(await exists(
					query,
					"select count(*) as total from pg_type where typname = 'payment_receipt_status' and typnamespace = to_regnamespace(current_schema())::oid",
				)),
		},
		alter,
	];
};

const intentReceipt = (dialect: SqlDialect): string =>
	dialect === "postgres"
		? `nullif(i."provider_metadata"->>'provider_receipt_number', '')`
		: "nullif(json_unquote(json_extract(i.`provider_metadata`, '$.provider_receipt_number')) collate utf8mb4_0900_bin, '')";

const chargedAmount = (dialect: SqlDialect): string =>
	dialect === "postgres"
		? `(i."amount" + 99) / 100 * 100`
		: "(i.`amount` + 99) div 100 * 100";

const linked = (dialect: SqlDialect): string => {
	const q = (name: string) => quote(dialect, name);
	return `(r.${q("payment_intent_id")} is not null or r.${q("matched_invoice_id")} is not null or exists (select 1 from ${q("customer_balance_transactions")} c where c.${q("payment_receipt_id")} = r.${q("id")}) or exists (select 1 from ${q("payment_intents")} i where i.${q("status")} = 'SUCCEEDED' and i.${q("payment_provider")} = r.${q("provider")} and ${intentReceipt(dialect)} = r.${q("provider_transaction_id")}))`;
};

const verificationSet = (dialect: SqlDialect): string => {
	if (dialect === "postgres") {
		return `coalesce(r."raw_payload"->'verification' not in ('null', 'false', '0', '""'), false)`;
	}
	const marker = "json_extract(r.`raw_payload`, '$.verification')";
	return `coalesce(${["null", "false", "0", '""'].map((falsy) => `${marker} <> cast('${falsy}' as json)`).join(" and ")}, false)`;
};

const fill = (
	dialect: SqlDialect,
	status: "SETTLED" | "DETECTED" | "UNMATCHED",
): string => {
	const q = (name: string) => quote(dialect, name);
	return [
		`${q("status")} = '${status}'`,
		`${q("status_changes")} = ${dialect === "postgres" ? "'[]'::jsonb" : "json_array()"}`,
		`${q("network")} = '${NETWORK}'`,
		`${q("asset_id")} = ${dialect === "postgres" ? `r."currency"::text` : "r.`currency`"}`,
		`${q("asset_amount")} = r.${q("amount")}`,
		`${q("payer_type")} = case when r.${q("normalized_payer_phone_number")} is null then null else 'phone' end`,
		`${q("payer_identifier")} = r.${q("normalized_payer_phone_number")}`,
		`${q("account")} = r.${q("receiver_account_id")}`,
		`${q("occurred_at")} = r.${q("provider_recorded_at")}`,
		`${q("settled_at")} = ${status === "SETTLED" ? `r.${q("updated_at")}` : "null"}`,
	].join(", ");
};

const backfillStatements = (
	dialect: SqlDialect,
	window: StepWindow | null,
): StepStatement[] => {
	if (window === null) return [];
	const q = (name: string) => quote(dialect, name);
	const range =
		dialect === "postgres"
			? `r."id" > $1 and r."id" <= $2`
			: "r.`id` > ? and r.`id` <= ?";
	const params = [window.after, window.upTo];
	const update = (
		status: "SETTLED" | "DETECTED" | "UNMATCHED",
		when: string,
	): StepStatement => {
		const pending = `${q(RECEIPTS)} as r where r.${q("status")} is null and ${range} and ${when}`;
		return {
			sql: `update ${q(RECEIPTS)} as r set ${fill(dialect, status)} where r.${q("status")} is null and ${range} and ${when}`,
			params,
			done: async (query) =>
				Number(
					(await query(`select count(*) as total from ${pending}`, params))
						.rows[0]?.total ?? 0,
				) === 0,
		};
	};
	return [
		update("SETTLED", linked(dialect)),
		update("DETECTED", verificationSet(dialect)),
		update("UNMATCHED", "true"),
	];
};

const missingStkReceipts = (dialect: SqlDialect): string => {
	const q = (name: string) => quote(dialect, name);
	return `from ${q("payment_intents")} i where i.${q("status")} = 'SUCCEEDED' and ${intentReceipt(dialect)} is not null and not exists (select 1 from ${q(RECEIPTS)} r where r.${q("payment_intent_id")} = i.${q("id")} or (r.${q("provider")} = i.${q("payment_provider")} and r.${q("provider_transaction_id")} = ${intentReceipt(dialect)}))`;
};

const stkInsert = (dialect: SqlDialect): string => {
	const q = (name: string) => quote(dialect, name);
	const account = `coalesce((select a.${q("account")} from ${q("payment_attempts")} a where a.${q("payment_intent_id")} = i.${q("id")} order by a.${q("created_at")} desc, a.${q("id")} desc limit 1), '')`;
	const values: [string, string][] = [
		["id", `i.${q("id")}`],
		["provider", `i.${q("payment_provider")}`],
		["provider_transaction_id", intentReceipt(dialect)],
		["payment_reference", intentReceipt(dialect)],
		["amount", chargedAmount(dialect)],
		["currency", `i.${q("currency")}`],
		[
			"provider_transaction_time",
			dialect === "postgres"
				? `to_char(i."completed_at" at time zone 'UTC' + interval '3 hours', 'YYYYMMDDHH24MISS')`
				: "date_format(date_add(i.`completed_at`, interval 3 hour), '%Y%m%d%H%i%s')",
		],
		["provider_recorded_at", `i.${q("completed_at")}`],
		["receiver_account_id", account],
		["payer_phone_number", `i.${q("phone_number")}`],
		["normalized_payer_phone_number", `i.${q("phone_number")}`],
		["payment_intent_id", `i.${q("id")}`],
		["raw_payload", dialect === "postgres" ? "'{}'::jsonb" : "json_object()"],
		["status", "'SETTLED'"],
		["status_changes", dialect === "postgres" ? "'[]'::jsonb" : "json_array()"],
		["network", `'${NETWORK}'`],
		[
			"asset_id",
			dialect === "postgres" ? `i."currency"::text` : "i.`currency`",
		],
		["asset_amount", chargedAmount(dialect)],
		["payer_type", "'phone'"],
		["payer_identifier", `i.${q("phone_number")}`],
		["account", account],
		["occurred_at", `i.${q("completed_at")}`],
		["settled_at", `i.${q("completed_at")}`],
		[
			"created_at",
			dialect === "postgres" ? "statement_timestamp()" : "utc_timestamp(6)",
		],
		[
			"updated_at",
			dialect === "postgres" ? "statement_timestamp()" : "utc_timestamp(6)",
		],
	];
	return `insert into ${q(RECEIPTS)} (${values.map(([name]) => q(name)).join(", ")}) select ${values.map(([, value]) => value).join(", ")} ${missingStkReceipts(dialect)}`;
};

const noMissingStkReceipts = async (query: QueryFn, dialect: SqlDialect) =>
	!(await columnExists(
		query,
		dialect,
		"payment_intents",
		"provider_metadata",
	)) ||
	!(await exists(
		query,
		`select count(*) as total ${missingStkReceipts(dialect)}`,
	));

const keyStatements = (dialect: SqlDialect): StepStatement[] => {
	const q = (name: string) => quote(dialect, name);
	const required = REQUIRED.map(([name, types]) =>
		dialect === "postgres"
			? `alter column "${name}" set not null`
			: `modify column \`${name}\` ${types.mysql} not null`,
	).join(", ");
	return [
		{
			sql: stkInsert(dialect),
			done: (query) => noMissingStkReceipts(query, dialect),
		},
		{
			sql: `alter table ${q(RECEIPTS)} ${required}`,
			done: (query) => statusRequired(query, dialect),
		},
		{
			sql: `create unique index ${q(NEW_UNIQUE)} on ${q(RECEIPTS)} (${q("provider")}, ${q("network")}, ${q("provider_transaction_id")})`,
			done: (query) => indexExists(query, dialect, NEW_UNIQUE),
		},
		{
			sql:
				dialect === "postgres"
					? `drop index "${OLD_UNIQUE}"`
					: `alter table \`${RECEIPTS}\` drop index \`${OLD_UNIQUE}\``,
			done: async (query) => !(await indexExists(query, dialect, OLD_UNIQUE)),
		},
	];
};

const allDone = async (
	query: QueryFn,
	statements: readonly StepStatement[],
): Promise<boolean> => {
	for (const statement of statements) {
		if (!(await statement.done?.(query))) return false;
	}
	return true;
};

export const paymentReceiptColumns: MigrationStep = {
	id: "2026-11-24-01-payment-receipt-columns",
	position: "before_diff",
	tables: [RECEIPTS],
	statements: columnsStatements,
	isApplied: (query, dialect) =>
		columnExists(query, dialect, RECEIPTS, "status"),
};

export const paymentReceiptStatusBackfill: MigrationStep = {
	id: "2026-11-24-02-payment-receipt-status-backfill",
	position: "before_diff",
	tables: [RECEIPTS, "payment_intents", "customer_balance_transactions"],
	window: { table: RECEIPTS, size: 1000 },
	statements: backfillStatements,
	isApplied: async (query, dialect) =>
		(await columnExists(query, dialect, RECEIPTS, "status")) &&
		!(await exists(
			query,
			`select count(*) as total from ${quote(dialect, RECEIPTS)} where ${quote(dialect, "status")} is null`,
		)),
};

export const paymentReceiptKey: MigrationStep = {
	id: "2026-11-24-03-payment-receipt-key",
	position: "before_diff",
	tables: [RECEIPTS, "payment_intents", "payment_attempts"],
	statements: keyStatements,
	isApplied: async (query, dialect) =>
		(await columnExists(query, dialect, RECEIPTS, "status")) &&
		(await allDone(query, keyStatements(dialect))),
};

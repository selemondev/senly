import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepColumn, StepWrite } from "../step";

const RECEIPTS = "payment_receipts";
const TRANSACTIONS = "transactions";
const TYPE_ENUM = "transaction_type";
const NEXT_TYPE_ENUM = "transaction_type_next";
const MYSQL_TYPE_CHECK = "senly_enum_transactions_type";
const TYPE_LABEL = "PAYMENT";
const MYSQL_DROPPED_CHECKS = ["senly_domain_af6b3fcd", "senly_domain_852281f5"];
const RETIRED_COLUMNS: readonly StepColumn[] = [
	{ table: RECEIPTS, column: "provider_recorded_at" },
	{ table: RECEIPTS, column: "receiver_account_id" },
	{ table: RECEIPTS, column: "raw_payload" },
];

const q = (dialect: SqlDialect, name: string): string =>
	dialect === "postgres" ? `"${name}"` : `\`${name}\``;

const schemaOf = (dialect: SqlDialect): string =>
	dialect === "postgres" ? "current_schema()" : "database()";

const countOf = async (query: QueryFn, sql: string): Promise<number> =>
	Number((await query(sql)).rows[0]?.total ?? 0);

const columnExists = async (
	query: QueryFn,
	dialect: SqlDialect,
	column: string,
): Promise<boolean> =>
	(await countOf(
		query,
		`select count(*) as total from information_schema.columns where table_schema = ${schemaOf(dialect)} and table_name = '${RECEIPTS}' and column_name = '${column}'`,
	)) > 0;

const retiredGone = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<boolean> => {
	for (const { column } of RETIRED_COLUMNS) {
		if (await columnExists(query, dialect, column)) return false;
	}
	return true;
};

const rawRequired = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<boolean> =>
	(await countOf(
		query,
		`select count(*) as total from information_schema.columns where table_schema = ${schemaOf(dialect)} and table_name = '${RECEIPTS}' and column_name = 'raw' and is_nullable = 'NO'`,
	)) > 0;

const pgLabelsOf = async (query: QueryFn, type: string): Promise<string[]> =>
	(
		await query(
			`select e.enumlabel as label from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = '${type}' and t.typnamespace = to_regnamespace(current_schema())::oid order by e.enumsortorder`,
		)
	).rows.map((row) => String(row.label));

const typeNarrowed = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<boolean> => {
	if (dialect === "postgres") {
		return (
			(await pgLabelsOf(query, TYPE_ENUM)).join(",") === TYPE_LABEL &&
			(await pgLabelsOf(query, NEXT_TYPE_ENUM)).length === 0
		);
	}
	const type = (
		await query(
			`select column_type as type from information_schema.columns where table_schema = database() and table_name = '${TRANSACTIONS}' and column_name = 'type'`,
		)
	).rows[0]?.type;
	return String(type ?? "").replaceAll(" ", "") === `enum('${TYPE_LABEL}')`;
};

const unsetRaw = (dialect: SqlDialect): string =>
	dialect === "postgres"
		? `("raw" is null or jsonb_typeof("raw") = 'null')`
		: "(`raw` is null or json_type(`raw`) collate utf8mb4_0900_bin = 'NULL')";

const conflicts = (dialect: SqlDialect): [string, string][] => {
	const c = (name: string) => q(dialect, name);
	return [
		[
			"occurred_at and provider_recorded_at",
			`${c("occurred_at")} <> ${c("provider_recorded_at")}`,
		],
		[
			"account and receiver_account_id",
			`${c("account")} <> '' and ${c("receiver_account_id")} <> '' and ${c("account")} <> ${c("receiver_account_id")}`,
		],
		[
			"raw and raw_payload",
			`not ${unsetRaw(dialect)} and ${c("raw")} <> ${c("raw_payload")}`,
		],
	];
};

const refuse = (
	dialect: SqlDialect,
	table: string,
	where: string,
	finished: (query: QueryFn) => Promise<boolean>,
	problem: string,
): StepWrite => ({
	done: async (query) =>
		(await finished(query)) ||
		(await countOf(
			query,
			`select count(*) as total from ${q(dialect, table)} where ${where}`,
		)) === 0,
	run: async (query) => {
		const ids = (
			await query(
				`select ${q(dialect, "id")} as id from ${q(dialect, table)} where ${where} order by ${q(dialect, "id")} limit 20`,
			)
		).rows.map((row) => String(row.id));
		throw new Error(
			`${table} rows ${ids.join(", ")} ${problem}. Fix these rows, then run migrate again.`,
		);
	},
});

const sqlWrite = (
	sql: string,
	done: (query: QueryFn) => Promise<boolean>,
): StepWrite => ({
	done,
	run: async (query) => {
		await query(sql);
	},
});

const copyWrite = (
	dialect: SqlDialect,
	set: string,
	where: string,
): StepWrite =>
	sqlWrite(
		`update ${q(dialect, RECEIPTS)} set ${set} where ${where}`,
		async (query) =>
			(await retiredGone(query, dialect)) ||
			(await countOf(
				query,
				`select count(*) as total from ${q(dialect, RECEIPTS)} where ${where}`,
			)) === 0,
	);

const narrowTypeWrites = (dialect: SqlDialect): StepWrite[] => {
	const narrowed = (query: QueryFn) => typeNarrowed(query, dialect);
	if (dialect === "mysql") {
		return [
			sqlWrite(
				`alter table \`${TRANSACTIONS}\` drop check \`${MYSQL_TYPE_CHECK}\`, modify column \`type\` enum('${TYPE_LABEL}') not null default '${TYPE_LABEL}', add constraint \`${MYSQL_TYPE_CHECK}\` check (\`type\` in ('${TYPE_LABEL}'))`,
				narrowed,
			),
		];
	}
	return [
		sqlWrite(
			`create type "${NEXT_TYPE_ENUM}" as enum ('${TYPE_LABEL}')`,
			async (query) =>
				(await narrowed(query)) ||
				(await pgLabelsOf(query, NEXT_TYPE_ENUM)).length > 0,
		),
		sqlWrite(
			`alter table "${TRANSACTIONS}" alter column "type" drop default, alter column "type" type "${NEXT_TYPE_ENUM}" using "type"::text::"${NEXT_TYPE_ENUM}", alter column "type" set default '${TYPE_LABEL}'`,
			async (query) =>
				(await narrowed(query)) ||
				(
					await query(
						`select udt_name as type from information_schema.columns where table_schema = current_schema() and table_name = '${TRANSACTIONS}' and column_name = 'type'`,
					)
				).rows[0]?.type === NEXT_TYPE_ENUM,
		),
		sqlWrite(
			`drop type "${TYPE_ENUM}"`,
			async (query) =>
				(await narrowed(query)) ||
				(await pgLabelsOf(query, TYPE_ENUM)).length === 0,
		),
		sqlWrite(
			`alter type "${NEXT_TYPE_ENUM}" rename to "${TYPE_ENUM}"`,
			narrowed,
		),
	];
};

const dropColumnsSql = (dialect: SqlDialect): string =>
	dialect === "postgres"
		? `alter table "${RECEIPTS}" ${RETIRED_COLUMNS.map(({ column }) => `drop column if exists "${column}"`).join(", ")}`
		: `alter table \`${RECEIPTS}\` ${[
				...MYSQL_DROPPED_CHECKS.map((check) => `drop check \`${check}\``),
				...RETIRED_COLUMNS.map(({ column }) => `drop column \`${column}\``),
			].join(", ")}`;

const writesFor = (dialect: SqlDialect): StepWrite[] => {
	const c = (name: string) => q(dialect, name);
	return [
		refuse(
			dialect,
			TRANSACTIONS,
			`${c("type")} <> '${TYPE_LABEL}'`,
			(query) => typeNarrowed(query, dialect),
			`have a type other than ${TYPE_LABEL}, which this version drops`,
		),
		...conflicts(dialect).map(([columns, where]) =>
			refuse(
				dialect,
				RECEIPTS,
				where,
				(query) => retiredGone(query, dialect),
				`hold different values in ${columns}`,
			),
		),
		...narrowTypeWrites(dialect),
		copyWrite(
			dialect,
			`${c("account")} = ${c("receiver_account_id")}`,
			`${c("account")} = '' and ${c("receiver_account_id")} <> ''`,
		),
		copyWrite(dialect, `${c("raw")} = ${c("raw_payload")}`, unsetRaw(dialect)),
		sqlWrite(
			dialect === "postgres"
				? `alter table "${RECEIPTS}" alter column "raw" set not null`
				: `alter table \`${RECEIPTS}\` modify column \`raw\` json not null`,
			(query) => rawRequired(query, dialect),
		),
		sqlWrite(dropColumnsSql(dialect), (query) => retiredGone(query, dialect)),
	];
};

export const receiptNeutralColumns: MigrationStep = {
	id: "2026-11-28-14-receipt-neutral-columns",
	position: "before_diff",
	tables: [RECEIPTS, TRANSACTIONS],
	retiresColumns: RETIRED_COLUMNS,
	statements: () => [],
	writes: writesFor,
	isApplied: async (query, dialect) =>
		(await typeNarrowed(query, dialect)) &&
		(await rawRequired(query, dialect)) &&
		(await retiredGone(query, dialect)),
};

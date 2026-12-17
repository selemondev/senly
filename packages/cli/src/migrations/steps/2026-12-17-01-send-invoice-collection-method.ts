import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepWrite } from "../step";

const INVOICES = "invoices";
const SUBSCRIPTIONS = "subscriptions";
const TYPE_ENUM = "collection_method_type";
const NEXT_TYPE_ENUM = "collection_method_type_next";
const LABEL = "SEND_INVOICE";
const SUBSCRIPTIONS_CHECK = "subscriptions_collection_method_days_check";
const MYSQL_INVOICES_ENUM_CHECK = "senly_enum_invoices_collection_method";
const MYSQL_SUBSCRIPTIONS_ENUM_CHECK =
	"senly_enum_subscriptions_collection_method";

const countOf = async (query: QueryFn, sql: string): Promise<number> =>
	Number((await query(sql)).rows[0]?.total ?? 0);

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
			(await pgLabelsOf(query, TYPE_ENUM)).join(",") === LABEL &&
			(await pgLabelsOf(query, NEXT_TYPE_ENUM)).length === 0
		);
	}
	for (const table of [INVOICES, SUBSCRIPTIONS]) {
		const type = (
			await query(
				`select column_type as type from information_schema.columns where table_schema = database() and table_name = '${table}' and column_name = 'collection_method'`,
			)
		).rows[0]?.type;
		if (String(type ?? "").replaceAll(" ", "") !== `enum('${LABEL}')`) {
			return false;
		}
	}
	return true;
};

const sqlWrite = (
	sql: string,
	done: (query: QueryFn) => Promise<boolean>,
): StepWrite => ({
	done,
	run: async (query) => {
		await query(sql);
	},
});

const pgColumnUsesNext = async (
	query: QueryFn,
	table: string,
): Promise<boolean> =>
	(
		await query(
			`select udt_name as type from information_schema.columns where table_schema = current_schema() and table_name = '${table}' and column_name = 'collection_method'`,
		)
	).rows[0]?.type === NEXT_TYPE_ENUM;

const checkUpdated = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<boolean> => {
	if (dialect === "postgres") {
		const def = String(
			(
				await query(
					`select pg_get_constraintdef(c.oid) as def from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = current_schema() and t.relname = '${SUBSCRIPTIONS}' and c.conname = '${SUBSCRIPTIONS_CHECK}'`,
				)
			).rows[0]?.def ?? "",
		);
		return def.length > 0 && !def.includes("CHARGE_AUTOMATICALLY");
	}
	const def = String(
		(
			await query(
				`select check_clause as def from information_schema.check_constraints where constraint_schema = database() and constraint_name = '${SUBSCRIPTIONS_CHECK}'`,
			)
		).rows[0]?.def ?? "",
	);
	return def.length > 0 && !def.includes("CHARGE_AUTOMATICALLY");
};

const writesFor = (dialect: SqlDialect): StepWrite[] => {
	const narrowed = (query: QueryFn) => typeNarrowed(query, dialect);
	if (dialect === "mysql") {
		return [
			sqlWrite(
				`alter table \`${SUBSCRIPTIONS}\` drop check \`${SUBSCRIPTIONS_CHECK}\``,
				async (query) =>
					(await checkUpdated(query, dialect)) ||
					(await countOf(
						query,
						`select count(*) as total from information_schema.table_constraints where table_schema = database() and table_name = '${SUBSCRIPTIONS}' and constraint_name = '${SUBSCRIPTIONS_CHECK}'`,
					)) === 0,
			),
			sqlWrite(
				`update \`${SUBSCRIPTIONS}\` set \`collection_method\` = '${LABEL}', \`days_until_due\` = null where \`collection_method\` <> '${LABEL}'`,
				async (query) =>
					(await narrowed(query)) ||
					(await countOf(
						query,
						`select count(*) as total from \`${SUBSCRIPTIONS}\` where \`collection_method\` <> '${LABEL}'`,
					)) === 0,
			),
			sqlWrite(
				`update \`${INVOICES}\` set \`collection_method\` = '${LABEL}', \`due_date\` = null where \`collection_method\` <> '${LABEL}'`,
				async (query) =>
					(await narrowed(query)) ||
					(await countOf(
						query,
						`select count(*) as total from \`${INVOICES}\` where \`collection_method\` <> '${LABEL}'`,
					)) === 0,
			),
			sqlWrite(
				`alter table \`${SUBSCRIPTIONS}\` drop check \`${MYSQL_SUBSCRIPTIONS_ENUM_CHECK}\`, modify column \`collection_method\` enum('${LABEL}') not null default '${LABEL}', add constraint \`${MYSQL_SUBSCRIPTIONS_ENUM_CHECK}\` check (\`collection_method\` in ('${LABEL}'))`,
				narrowed,
			),
			sqlWrite(
				`alter table \`${INVOICES}\` drop check \`${MYSQL_INVOICES_ENUM_CHECK}\`, modify column \`collection_method\` enum('${LABEL}') not null default '${LABEL}', add constraint \`${MYSQL_INVOICES_ENUM_CHECK}\` check (\`collection_method\` in ('${LABEL}'))`,
				narrowed,
			),
			sqlWrite(
				`alter table \`${SUBSCRIPTIONS}\` add constraint \`${SUBSCRIPTIONS_CHECK}\` check ((\`days_until_due\` is null) or (\`days_until_due\` > 0))`,
				(query) => checkUpdated(query, dialect),
			),
		];
	}
	return [
		sqlWrite(
			`alter table "${SUBSCRIPTIONS}" drop constraint if exists "${SUBSCRIPTIONS_CHECK}"`,
			(query) => checkUpdated(query, dialect),
		),
		sqlWrite(
			`update "${SUBSCRIPTIONS}" set "collection_method" = '${LABEL}', "days_until_due" = null where "collection_method" <> '${LABEL}'`,
			async (query) =>
				(await narrowed(query)) ||
				(await countOf(
					query,
					`select count(*) as total from "${SUBSCRIPTIONS}" where "collection_method" <> '${LABEL}'`,
				)) === 0,
		),
		sqlWrite(
			`update "${INVOICES}" set "collection_method" = '${LABEL}', "due_date" = null where "collection_method" <> '${LABEL}'`,
			async (query) =>
				(await narrowed(query)) ||
				(await countOf(
					query,
					`select count(*) as total from "${INVOICES}" where "collection_method" <> '${LABEL}'`,
				)) === 0,
		),
		sqlWrite(
			`create type "${NEXT_TYPE_ENUM}" as enum ('${LABEL}')`,
			async (query) =>
				(await narrowed(query)) ||
				(await pgLabelsOf(query, NEXT_TYPE_ENUM)).length > 0,
		),
		sqlWrite(
			`alter table "${SUBSCRIPTIONS}" alter column "collection_method" drop default, alter column "collection_method" type "${NEXT_TYPE_ENUM}" using "collection_method"::text::"${NEXT_TYPE_ENUM}", alter column "collection_method" set default '${LABEL}'`,
			async (query) =>
				(await narrowed(query)) ||
				(await pgColumnUsesNext(query, SUBSCRIPTIONS)),
		),
		sqlWrite(
			`alter table "${INVOICES}" alter column "collection_method" drop default, alter column "collection_method" type "${NEXT_TYPE_ENUM}" using "collection_method"::text::"${NEXT_TYPE_ENUM}", alter column "collection_method" set default '${LABEL}'`,
			async (query) =>
				(await narrowed(query)) || (await pgColumnUsesNext(query, INVOICES)),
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
		sqlWrite(
			`alter table "${SUBSCRIPTIONS}" add constraint "${SUBSCRIPTIONS_CHECK}" check (("days_until_due" is null) or ("days_until_due" > 0))`,
			(query) => checkUpdated(query, dialect),
		),
	];
};

export const sendInvoiceCollectionMethod: MigrationStep = {
	id: "2026-12-17-01-send-invoice-collection-method",
	position: "before_diff",
	tables: [INVOICES, SUBSCRIPTIONS],
	statements: () => [],
	writes: writesFor,
	isApplied: async (query, dialect) =>
		(await typeNarrowed(query, dialect)) &&
		(await checkUpdated(query, dialect)),
};

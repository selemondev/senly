import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepStatement } from "../step";

const TABLE = "payment_intents";
const INDEXES = [
	{ name: "payment_intent_status_updated_idx", column: "updated_at" },
	{ name: "payment_intent_status_completed_idx", column: "completed_at" },
] as const;

type WindowIndex = (typeof INDEXES)[number];

const postgresValidity = async (
	query: QueryFn,
	name: string,
): Promise<boolean | null> => {
	const row = (
		await query(
			`select i.indisvalid as valid from pg_index i join pg_class c on c.oid = i.indexrelid where c.relname = '${name}' and c.relnamespace = to_regnamespace(current_schema())::oid`,
		)
	).rows[0];
	return row === undefined ? null : row.valid === true;
};

const indexBuilt = async (
	query: QueryFn,
	dialect: SqlDialect,
	name: string,
): Promise<boolean> =>
	dialect === "postgres"
		? (await postgresValidity(query, name)) === true
		: Number(
				(
					await query(
						`select count(*) as total from information_schema.statistics where table_schema = database() and table_name = '${TABLE}' and index_name = '${name}'`,
					)
				).rows[0]?.total ?? 0,
			) > 0;

const postgresStatements = ({ name, column }: WindowIndex): StepStatement[] => [
	{
		sql: `drop index concurrently if exists "${name}"`,
		done: async (query) => (await postgresValidity(query, name)) !== false,
	},
	{
		sql: `create index concurrently if not exists "${name}" on "${TABLE}" ("status", "${column}")`,
		done: (query) => indexBuilt(query, "postgres", name),
	},
];

const mysqlStatements = ({ name, column }: WindowIndex): StepStatement[] => [
	{
		sql: `alter table \`${TABLE}\` add index \`${name}\` (\`status\`, \`${column}\`), algorithm=inplace, lock=none`,
		done: (query) => indexBuilt(query, "mysql", name),
	},
];

export const paymentIntentWindowIndexes: MigrationStep = {
	id: "2026-11-28-16-payment-intent-window-indexes",
	position: "before_diff",
	tables: [TABLE],
	statements: (dialect) =>
		INDEXES.flatMap(
			dialect === "postgres" ? postgresStatements : mysqlStatements,
		),
	isApplied: async (query, dialect) => {
		for (const { name } of INDEXES) {
			if (!(await indexBuilt(query, dialect, name))) return false;
		}
		return true;
	},
};

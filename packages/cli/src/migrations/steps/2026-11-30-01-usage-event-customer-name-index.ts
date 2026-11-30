import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep } from "../step";

const TABLE = "usage_events";
const INDEX = "usage_events_customer_id_name_timestamp_idx";

const postgresValidity = async (query: QueryFn): Promise<boolean | null> => {
	const row = (
		await query(
			`select i.indisvalid as valid from pg_index i join pg_class c on c.oid = i.indexrelid where c.relname = '${INDEX}' and c.relnamespace = to_regnamespace(current_schema())::oid`,
		)
	).rows[0];
	return row === undefined ? null : row.valid === true;
};

const indexBuilt = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<boolean> =>
	dialect === "postgres"
		? (await postgresValidity(query)) === true
		: Number(
				(
					await query(
						`select count(*) as total from information_schema.statistics where table_schema = database() and table_name = '${TABLE}' and index_name = '${INDEX}'`,
					)
				).rows[0]?.total ?? 0,
			) > 0;

export const usageEventCustomerNameIndex: MigrationStep = {
	id: "2026-11-30-01-usage-event-customer-name-index",
	position: "before_diff",
	tables: [TABLE],
	statements: (dialect) =>
		dialect === "postgres"
			? [
					{
						sql: `drop index concurrently if exists "${INDEX}"`,
						done: async (query) => (await postgresValidity(query)) !== false,
					},
					{
						sql: `create index concurrently if not exists "${INDEX}" on "${TABLE}" ("customer_id", "name", "timestamp")`,
						done: (query) => indexBuilt(query, "postgres"),
					},
				]
			: [
					{
						sql: `alter table \`${TABLE}\` add index \`${INDEX}\` (\`customer_id\`, \`name\`, \`timestamp\`), algorithm=inplace, lock=none`,
						done: (query) => indexBuilt(query, "mysql"),
					},
				],
	isApplied: (query, dialect) => indexBuilt(query, dialect),
};

import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep } from "../step";

/** With `postgresWhere`, the index is a PostgreSQL partial index kept outside the shared schema; MySQL has no partial indexes, so it gets nothing. */
export const onlineIndexStep = (input: {
	id: string;
	table: string;
	index: string;
	columns: readonly string[];
	postgresWhere?: string;
}): MigrationStep => {
	const { id, table, index, columns, postgresWhere } = input;

	const postgresValidity = async (query: QueryFn): Promise<boolean | null> => {
		const row = (
			await query(
				`select i.indisvalid as valid from pg_index i join pg_class c on c.oid = i.indexrelid where c.relname = '${index}' and c.relnamespace = to_regnamespace(current_schema())::oid`,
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
							`select count(*) as total from information_schema.statistics where table_schema = database() and table_name = '${table}' and index_name = '${index}'`,
						)
					).rows[0]?.total ?? 0,
				) > 0;

	return {
		id,
		position: "before_diff",
		tables: [table],
		statements: (dialect) =>
			dialect === "postgres"
				? [
						{
							sql: `drop index concurrently if exists "${index}"`,
							done: async (query) => (await postgresValidity(query)) !== false,
						},
						{
							sql: `create index concurrently if not exists "${index}" on "${table}" (${columns.map((column) => `"${column}"`).join(", ")})${postgresWhere ? ` where ${postgresWhere}` : ""}`,
							done: (query) => indexBuilt(query, "postgres"),
						},
					]
				: postgresWhere
					? []
					: [
							{
								sql: `alter table \`${table}\` add index \`${index}\` (${columns.map((column) => `\`${column}\``).join(", ")}), algorithm=inplace, lock=none`,
								done: (query) => indexBuilt(query, "mysql"),
							},
						],
		isApplied: async (query, dialect) =>
			(dialect === "mysql" && postgresWhere !== undefined) ||
			indexBuilt(query, dialect),
	};
};

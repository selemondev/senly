import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep } from "../step";

const tables = ["refunds", "transactions", "payouts"] as const;
const generated = "senly_refunds_external_reversal_reference_idx";

const postgres = `select t.relname as tbl,c.relname as name,
(i.indisunique and i.indisvalid and i.indisready and i.indpred is null
 and i.indnkeyatts=2 and i.indkey[0]=p.attnum and i.indkey[1]=r.attnum) as scoped
from pg_index i
join pg_class t on t.oid=i.indrelid
join pg_class c on c.oid=i.indexrelid
join pg_attribute p on p.attrelid=i.indrelid and p.attname='provider'
join pg_attribute r on r.attrelid=i.indrelid and r.attname='provider_reference'
where i.indrelid in ('refunds'::regclass,'transactions'::regclass,'payouts'::regclass)`;

const mysql = `select table_name as tbl,index_name as name,
(max(non_unique)=0 and count(*)=2 and count(sub_part)=0 and
group_concat(column_name order by seq_in_index)='provider,provider_reference') as scoped,0 as helper
from information_schema.statistics
where table_schema=database() and table_name in ('refunds','transactions','payouts')
group by table_name,index_name
union all
select table_name,null,0,1 from information_schema.columns
where table_schema=database() and table_name='refunds'
and column_name='${generated}' and extra='STORED GENERATED' and generation_expression<>''`;

async function keys(query: QueryFn, dialect: SqlDialect) {
	const { rows } = await query(dialect === "postgres" ? postgres : mysql);
	return tables.map((table) => {
		const indexes = rows.filter((row) => row.tbl === table);
		const previous = [table + "_provider_reference_idx"];
		if (table === "refunds")
			previous.push("refunds_external_reversal_reference_idx");
		return {
			table,
			ready: indexes.some(
				(row) =>
					row.name === table + "_provider_reference_key" &&
					Number(row.scoped) === 1,
			),
			old: previous.filter((name) => indexes.some((row) => row.name === name)),
			column:
				table === "refunds" && indexes.some((row) => Number(row.helper) === 1),
		};
	});
}

export const providerReferences: MigrationStep = {
	id: "2026-12-27-03-provider-references",
	position: "after_diff",
	tables,
	statements: () => [],
	async isApplied(query, dialect) {
		return (await keys(query, dialect)).every(
			({ ready, old, column }) => ready && !old.length && !column,
		);
	},
	writes: (dialect) => [
		{
			done: async () => false,
			async run(query) {
				const state = await keys(query, dialect);
				for (const { table, ready } of state) {
					if (!ready)
						throw new Error(
							table +
								" needs a unique key on (provider, provider_reference) before removing global reference indexes.",
						);
				}
				for (const { table, old, column } of state) {
					if (dialect === "postgres") {
						if (old.length) await query("drop index " + old.join(", "));
					} else {
						const drops = old.map((name) => "drop index " + name);
						if (column) drops.push("drop column " + generated);
						if (drops.length)
							await query("alter table " + table + " " + drops.join(", "));
					}
				}
			},
		},
	],
};

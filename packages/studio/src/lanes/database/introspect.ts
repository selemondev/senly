/**
 * One postgres introspection pass over the connected database.
 *
 * The query set is the same one the schema harness uses to audit generated
 * DDL (packages/schema/src/harness/oracle/postgres.ts), widened from a single
 * schema to every non-system schema: the explorer shows the whole database,
 * not just Senly's tables. Each statement is its own read-only, time-boxed
 * transaction, so the pass never holds a snapshot open across round trips.
 */
import type {
	ColumnMeta,
	ForeignKeyMeta,
	IndexMeta,
	TableMeta,
} from "./contract";
import type { SqlExecutor } from "./executor";

/**
 * Non-system schemas only, qualified with the caller's column: `pg_temp_*` and
 * `pg_toast_temp_*` are per-session, and a bare `nspname` would be ambiguous
 * in the queries that join pg_namespace twice.
 */
const nonSystemSchema = (column: string): string =>
	`${column} not in ('pg_catalog', 'information_schema')
	    and ${column} not like 'pg_toast%'
	    and ${column} not like 'pg_temp%'`;

type TableRow = { table_schema: string; table_name: string };

type ColumnRow = {
	table_schema: string;
	table_name: string;
	column_name: string;
	data_type: string;
	udt_name: string;
	character_maximum_length: number | null;
	is_nullable: string;
	column_default: string | null;
	is_identity: string;
	is_generated: string;
	ordinal_position: number;
	enum_values: string[] | null;
};

type IndexRow = {
	schema_name: string;
	table_name: string;
	index_name: string;
	is_unique: boolean;
	is_primary: boolean;
	column_names: string[] | null;
};

type ForeignKeyRow = {
	schema_name: string;
	table_name: string;
	constraint_name: string;
	columns: string[] | null;
	target_schema: string;
	target_table: string;
	target_columns: string[] | null;
	on_delete: string;
	on_update: string;
};

type EstimateRow = {
	schema_name: string;
	table_name: string;
	row_estimate: number | string;
};

/**
 * `pg_constraint.confdeltype` / `confupdtype`. `a` is the default (no action),
 * which the UI should read as "nothing configured", hence null.
 */
const REFERENTIAL_ACTIONS: Record<string, string | null> = {
	a: null,
	r: "RESTRICT",
	c: "CASCADE",
	n: "SET NULL",
	d: "SET DEFAULT",
};

const TEXT_TABLES_SQL = `select table_schema, table_name
	   from information_schema.tables
	  where table_type = 'BASE TABLE'
	    and ${nonSystemSchema("table_schema")}
	  order by table_schema, table_name`;

const COLUMNS_SQL = `select c.table_schema, c.table_name, c.column_name, c.data_type,
	        c.udt_name, c.character_maximum_length, c.is_nullable,
	        c.column_default, c.is_identity, c.is_generated, c.ordinal_position,
	        (select array_agg(e.enumlabel::text order by e.enumsortorder)
	           from pg_type t
	           join pg_namespace tn on tn.oid = t.typnamespace
	           join pg_enum e on e.enumtypid = t.oid
	          where t.typname = c.udt_name and tn.nspname = c.udt_schema)
	          as enum_values
	   from information_schema.columns c
	  where ${nonSystemSchema("c.table_schema")}
	  order by c.table_schema, c.table_name, c.ordinal_position`;

// One pass covers both primary keys and secondary indexes: a primary key *is*
// a unique index, and reading pg_index avoids missing the `create unique
// index` form, which never shows up in information_schema.table_constraints.
const INDEXES_SQL = `select n.nspname as schema_name,
	        t.relname as table_name,
	        i.relname as index_name,
	        ix.indisunique as is_unique,
	        ix.indisprimary as is_primary,
	        (select array_agg(a.attname::text order by k.ord)
	           from unnest(ix.indkey::int2[]) with ordinality as k(attnum, ord)
	           join pg_attribute a
	             on a.attrelid = t.oid and a.attnum = k.attnum) as column_names
	   from pg_index ix
	   join pg_class i on i.oid = ix.indexrelid
	   join pg_class t on t.oid = ix.indrelid
	   join pg_namespace n on n.oid = t.relnamespace
	  where t.relkind = 'r' and ${nonSystemSchema("n.nspname")}
	  order by n.nspname, t.relname, i.relname`;

const FOREIGN_KEYS_SQL = `select n.nspname as schema_name,
	        c.relname as table_name,
	        con.conname as constraint_name,
	        (select array_agg(att.attname::text order by ord)
	           from unnest(con.conkey) with ordinality as k(attnum, ord)
	           join pg_attribute att
	             on att.attrelid = con.conrelid and att.attnum = k.attnum)
	          as columns,
	        tn.nspname as target_schema,
	        tc.relname as target_table,
	        (select array_agg(att.attname::text order by ord)
	           from unnest(con.confkey) with ordinality as k(attnum, ord)
	           join pg_attribute att
	             on att.attrelid = con.confrelid and att.attnum = k.attnum)
	          as target_columns,
	        con.confdeltype as on_delete,
	        con.confupdtype as on_update
	   from pg_constraint con
	   join pg_class c on c.oid = con.conrelid
	   join pg_class tc on tc.oid = con.confrelid
	   join pg_namespace n on n.oid = c.relnamespace
	   join pg_namespace tn on tn.oid = tc.relnamespace
	  where con.contype = 'f' and ${nonSystemSchema("n.nspname")}
	  order by n.nspname, c.relname, con.conname`;

const ESTIMATES_SQL = `select n.nspname as schema_name,
	        c.relname as table_name,
	        c.reltuples as row_estimate
	   from pg_class c
	   join pg_namespace n on n.oid = c.relnamespace
	  where c.relkind = 'r' and ${nonSystemSchema("n.nspname")}`;

const keyOf = (schema: string, table: string): string => `${schema}.${table}`;

/**
 * `information_schema` reports enums as `USER-DEFINED` and arrays as `ARRAY`,
 * which tells the UI nothing. Report the underlying type name instead —
 * `product_type`, `text[]` — and leave built-ins as postgres spells them.
 */
const readableType = (row: ColumnRow): string => {
	if (row.data_type === "ARRAY") {
		return `${row.udt_name.replace(/^_/, "")}[]`;
	}
	return row.data_type === "USER-DEFINED" ? row.udt_name : row.data_type;
};

type Draft = {
	columns: ColumnMeta[];
	primaryKey: string[];
	uniqueColumns: Set<string>;
	foreignKeys: ForeignKeyMeta[];
	indexes: IndexMeta[];
	approximateRowCount: number | null;
};

export const introspectPostgres = async (
	executor: SqlExecutor,
	senlyTables: ReadonlySet<string>,
): Promise<TableMeta[]> => {
	// Sequential on purpose: each statement opens its own transaction, and the
	// driver may be a single embedded connection where overlapping
	// transactions would nest.
	const tables = await executor.query<TableRow>(TEXT_TABLES_SQL, []);
	const columns = await executor.query<ColumnRow>(COLUMNS_SQL, []);
	const indexes = await executor.query<IndexRow>(INDEXES_SQL, []);
	const foreignKeys = await executor.query<ForeignKeyRow>(FOREIGN_KEYS_SQL, []);
	const estimates = await executor.query<EstimateRow>(ESTIMATES_SQL, []);

	const drafts: Record<string, Draft> = {};
	for (const row of tables.rows) {
		drafts[keyOf(row.table_schema, row.table_name)] = {
			columns: [],
			primaryKey: [],
			uniqueColumns: new Set(),
			foreignKeys: [],
			indexes: [],
			approximateRowCount: null,
		};
	}

	for (const row of indexes.rows) {
		const draft = drafts[keyOf(row.schema_name, row.table_name)];
		// Expression indexes report a null column list; there is nothing for the
		// UI to point at, so they are skipped.
		if (draft === undefined || row.column_names === null) continue;
		if (row.is_primary) {
			draft.primaryKey = row.column_names;
		} else {
			draft.indexes.push({
				name: row.index_name,
				columns: row.column_names,
				unique: row.is_unique,
			});
		}
		if (row.is_unique && row.column_names.length === 1) {
			draft.uniqueColumns.add(row.column_names[0] ?? "");
		}
	}

	for (const row of columns.rows) {
		const draft = drafts[keyOf(row.table_schema, row.table_name)];
		if (draft === undefined) continue;
		const identity = row.is_identity === "YES";
		draft.columns.push({
			name: row.column_name,
			dataType: readableType(row),
			nullable: row.is_nullable === "YES",
			isPrimaryKey: draft.primaryKey.includes(row.column_name),
			isUnique: draft.uniqueColumns.has(row.column_name),
			hasDefault: row.column_default !== null || identity,
			defaultExpression: row.column_default,
			// Identity columns are server-generated too, and the UI treats both
			// the same way: never editable, never required on insert.
			isGenerated: row.is_generated === "ALWAYS" || identity,
			enumValues: row.enum_values,
			maxLength: row.character_maximum_length,
			ordinal: row.ordinal_position,
		});
	}

	for (const row of foreignKeys.rows) {
		const draft = drafts[keyOf(row.schema_name, row.table_name)];
		if (draft === undefined || row.columns === null) continue;
		draft.foreignKeys.push({
			name: row.constraint_name,
			columns: row.columns,
			// Qualified only when the target lives in another schema, so the
			// common same-schema case stays a plain table name.
			referencedTable:
				row.target_schema === row.schema_name
					? row.target_table
					: keyOf(row.target_schema, row.target_table),
			referencedColumns: row.target_columns ?? [],
			onDelete: REFERENTIAL_ACTIONS[row.on_delete] ?? null,
			onUpdate: REFERENTIAL_ACTIONS[row.on_update] ?? null,
		});
	}

	for (const row of estimates.rows) {
		const draft = drafts[keyOf(row.schema_name, row.table_name)];
		if (draft === undefined) continue;
		const estimate = Number(row.row_estimate);
		// reltuples is -1 until the table is analyzed; a negative estimate is
		// "unknown", not "empty".
		draft.approximateRowCount =
			Number.isFinite(estimate) && estimate >= 0 ? Math.round(estimate) : null;
	}

	return tables.rows.map((row) => {
		const draft = drafts[keyOf(row.table_schema, row.table_name)];
		return {
			schema: row.table_schema,
			name: row.table_name,
			columns: draft?.columns ?? [],
			primaryKey: draft?.primaryKey ?? [],
			foreignKeys: draft?.foreignKeys ?? [],
			indexes: draft?.indexes ?? [],
			approximateRowCount: draft?.approximateRowCount ?? null,
			senlyOwned: senlyTables.has(row.table_name),
		};
	});
};

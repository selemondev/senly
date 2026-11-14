import type {
	ColumnMeta,
	ForeignKeyMeta,
	IndexMeta,
	TableMeta,
} from "./contract";
import type { SqlExecutor } from "./executor";

const IN_SCOPE = (column: string): string =>
	`(${column} = database() or database() is null)
	    and ${column} not in ('information_schema', 'mysql', 'performance_schema', 'sys')`;

type Numeric = number | string | null;

type TableRow = { table_schema: string; table_name: string };

type ColumnRow = {
	table_schema: string;
	table_name: string;
	column_name: string;
	data_type: string;
	column_type: string;
	character_maximum_length: Numeric;
	is_nullable: string;
	column_default: string | null;
	extra: string;
	ordinal_position: Numeric;
};

type IndexRow = {
	schema_name: string;
	table_name: string;
	index_name: string;
	non_unique: Numeric;
	column_name: string | null;
};

type ForeignKeyRow = {
	schema_name: string;
	table_name: string;
	constraint_name: string;
	column_name: string;
	target_schema: string;
	target_table: string;
	target_column: string;
	delete_rule: string;
	update_rule: string;
};

type EstimateRow = {
	schema_name: string;
	table_name: string;
	row_estimate: Numeric;
};

const TABLES_SQL = `select table_schema as table_schema, table_name as table_name
	   from information_schema.tables
	  where table_type = 'BASE TABLE' and ${IN_SCOPE("table_schema")}
	  order by table_schema, table_name`;

const COLUMNS_SQL = `select table_schema as table_schema, table_name as table_name,
	        column_name as column_name, data_type as data_type,
	        column_type as column_type,
	        character_maximum_length as character_maximum_length,
	        is_nullable as is_nullable, column_default as column_default,
	        extra as extra, ordinal_position as ordinal_position
	   from information_schema.columns
	  where ${IN_SCOPE("table_schema")}
	  order by table_schema, table_name, ordinal_position`;

const INDEXES_SQL = `select table_schema as schema_name, table_name as table_name,
	        index_name as index_name, non_unique as non_unique,
	        column_name as column_name
	   from information_schema.statistics
	  where ${IN_SCOPE("table_schema")}
	  order by table_schema, table_name, index_name, seq_in_index`;

const FOREIGN_KEYS_SQL = `select k.table_schema as schema_name, k.table_name as table_name,
	        k.constraint_name as constraint_name, k.column_name as column_name,
	        k.referenced_table_schema as target_schema,
	        k.referenced_table_name as target_table,
	        k.referenced_column_name as target_column,
	        r.delete_rule as delete_rule, r.update_rule as update_rule
	   from information_schema.key_column_usage k
	   join information_schema.referential_constraints r
	     on r.constraint_schema = k.constraint_schema
	    and r.constraint_name = k.constraint_name
	    and r.table_name = k.table_name
	  where k.referenced_table_name is not null and ${IN_SCOPE("k.table_schema")}
	  order by k.table_schema, k.table_name, k.constraint_name, k.ordinal_position`;

const ESTIMATES_SQL = `select table_schema as schema_name, table_name as table_name,
	        table_rows as row_estimate
	   from information_schema.tables
	  where table_type = 'BASE TABLE' and ${IN_SCOPE("table_schema")}`;

const PRIMARY = "PRIMARY";

const keyOf = (schema: string, table: string): string => `${schema}.${table}`;

const numberOrNull = (value: Numeric): number | null => {
	if (value === null) return null;
	const parsed = Number(value);
	return Number.isFinite(parsed) ? parsed : null;
};

const referentialAction = (rule: string): string | null =>
	rule === "NO ACTION" ? null : rule;

const ENUM_TYPE = /^enum\((.*)\)$/is;

export const enumValuesOf = (columnType: string): string[] | null => {
	const inner = ENUM_TYPE.exec(columnType)?.[1];
	if (inner === undefined) return null;
	const values: string[] = [];
	for (const match of inner.matchAll(/'((?:[^']|'')*)'/g)) {
		values.push((match[1] ?? "").replaceAll("''", "'"));
	}
	return values;
};

const readableType = (row: ColumnRow): string =>
	row.data_type === "enum" || row.data_type === "set"
		? row.data_type
		: row.column_type;

type Draft = {
	columns: ColumnMeta[];
	primaryKey: string[];
	uniqueColumns: Set<string>;
	foreignKeys: ForeignKeyMeta[];
	indexes: IndexMeta[];
	approximateRowCount: number | null;
};

type IndexDraft = {
	schema: string;
	table: string;
	name: string;
	unique: boolean;
	columns: string[];
	complete: boolean;
};

export const introspectMysql = async (
	executor: SqlExecutor,
	senlyTables: ReadonlySet<string>,
): Promise<TableMeta[]> => {
	const tables = await executor.query<TableRow>(TABLES_SQL, []);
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

	const indexDrafts: Record<string, IndexDraft> = {};
	for (const row of indexes.rows) {
		const id = `${keyOf(row.schema_name, row.table_name)}#${row.index_name}`;
		const draft = (indexDrafts[id] ??= {
			schema: row.schema_name,
			table: row.table_name,
			name: row.index_name,
			unique: numberOrNull(row.non_unique) === 0,
			columns: [],
			complete: true,
		});
		if (row.column_name === null) draft.complete = false;
		else draft.columns.push(row.column_name);
	}

	for (const index of Object.values(indexDrafts)) {
		const draft = drafts[keyOf(index.schema, index.table)];
		if (draft === undefined || !index.complete) continue;
		if (index.name === PRIMARY) {
			draft.primaryKey = index.columns;
		} else {
			draft.indexes.push({
				name: index.name,
				columns: index.columns,
				unique: index.unique,
			});
		}
		if (index.unique && index.columns.length === 1) {
			draft.uniqueColumns.add(index.columns[0] ?? "");
		}
	}

	for (const row of columns.rows) {
		const draft = drafts[keyOf(row.table_schema, row.table_name)];
		if (draft === undefined) continue;
		const autoIncrement = row.extra.toLowerCase().includes("auto_increment");
		draft.columns.push({
			name: row.column_name,
			dataType: readableType(row),
			nullable: row.is_nullable === "YES",
			isPrimaryKey: draft.primaryKey.includes(row.column_name),
			isUnique: draft.uniqueColumns.has(row.column_name),
			hasDefault: row.column_default !== null || autoIncrement,
			defaultExpression: row.column_default,
			isGenerated:
				autoIncrement || /(VIRTUAL|STORED) GENERATED/i.test(row.extra),
			enumValues: enumValuesOf(row.column_type),
			maxLength: numberOrNull(row.character_maximum_length),
			ordinal: numberOrNull(row.ordinal_position) ?? 0,
		});
	}

	const foreignKeyDrafts: Record<
		string,
		{ meta: ForeignKeyMeta; schema: string; table: string }
	> = {};
	for (const row of foreignKeys.rows) {
		const id = `${keyOf(row.schema_name, row.table_name)}#${row.constraint_name}`;
		const draft = (foreignKeyDrafts[id] ??= {
			schema: row.schema_name,
			table: row.table_name,
			meta: {
				name: row.constraint_name,
				columns: [],
				referencedTable:
					row.target_schema === row.schema_name
						? row.target_table
						: keyOf(row.target_schema, row.target_table),
				referencedColumns: [],
				onDelete: referentialAction(row.delete_rule),
				onUpdate: referentialAction(row.update_rule),
			},
		});
		draft.meta.columns.push(row.column_name);
		draft.meta.referencedColumns.push(row.target_column);
	}
	for (const { schema, table, meta } of Object.values(foreignKeyDrafts)) {
		drafts[keyOf(schema, table)]?.foreignKeys.push(meta);
	}

	for (const row of estimates.rows) {
		const draft = drafts[keyOf(row.schema_name, row.table_name)];
		if (draft === undefined) continue;
		const estimate = numberOrNull(row.row_estimate);
		draft.approximateRowCount =
			estimate !== null && estimate >= 0 ? Math.round(estimate) : null;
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

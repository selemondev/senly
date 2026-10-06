import type {
	LiveConstraint,
	LiveIndex,
	LiveSchema,
	QueryFn,
} from "./index.js";
import { field, groupTables, optionalText, text } from "./rows.js";

// Every query reads `database()`, the database unqualified DDL lands in.
const COLUMNS_SQL = `select c.table_name as table_name, c.column_name as column_name,
  c.column_type as column_type, c.is_nullable as is_nullable, c.column_default as column_default
from information_schema.columns c
join information_schema.tables t
  on t.table_schema = c.table_schema and t.table_name = c.table_name
where c.table_schema = database() and t.table_type = 'BASE TABLE'
order by c.table_name, c.ordinal_position`;

const STATISTICS_SQL = `select table_name as table_name, index_name as index_name,
  non_unique as non_unique, column_name as column_name, expression as expression
from information_schema.statistics
where table_schema = database()
order by table_name, index_name, seq_in_index`;

// Check constraint names are unique per database, so the clause joins on schema and name.
const CONSTRAINTS_SQL = `select tc.table_name as table_name, tc.constraint_name as constraint_name,
  tc.constraint_type as constraint_type, cc.check_clause as check_clause
from information_schema.table_constraints tc
left join information_schema.check_constraints cc
  on cc.constraint_schema = tc.constraint_schema and cc.constraint_name = tc.constraint_name
where tc.table_schema = database()
order by tc.table_name, tc.constraint_name`;

const TRIGGERS_SQL = `select event_object_table as table_name, trigger_name as trigger_name
from information_schema.triggers
where trigger_schema = database()
order by event_object_table, trigger_name`;

const CONSTRAINT_KINDS: Record<string, LiveConstraint["kind"]> = {
	"PRIMARY KEY": "primary-key",
	UNIQUE: "unique",
	"FOREIGN KEY": "foreign-key",
	CHECK: "check",
};

/** Drops the integer display widths MySQL before 8.0.19 reports; `tinyint(1)` stays, it is how booleans read back. */
const columnType = (raw: string): string => {
	const labelled = /^(enum|set)\(/i.exec(raw);
	if (labelled?.[1]) {
		// Labels are case-sensitive data, so only the keyword is lowercased.
		return `${labelled[1].toLowerCase()}${raw.slice(labelled[1].length)}`;
	}
	const type = raw.toLowerCase();
	if (type.startsWith("tinyint(1)")) return type;
	return type.replace(
		/^(tinyint|smallint|mediumint|int|integer|bigint)\(\d+\)/,
		"$1",
	);
};

export const introspectMysql = async (query: QueryFn): Promise<LiveSchema> => {
	const [current, columns, statistics, constraints, triggers] =
		await Promise.all([
			query("select database() as name"),
			query(COLUMNS_SQL),
			query(STATISTICS_SQL),
			query(CONSTRAINTS_SQL),
			query(TRIGGERS_SQL),
		]);

	// Statistics hold one row per key part, so parts gather under their index in key order.
	const indexes = new Map<string, { table: string; index: LiveIndex }>();
	for (const row of statistics.rows) {
		const table = text(row, "table_name");
		const name = text(row, "index_name");
		const key = `${table}\u0000${name}`;
		let entry = indexes.get(key);
		if (!entry) {
			entry = {
				table,
				index: {
					name,
					columns: [],
					unique: Number(field(row, "non_unique")) === 0,
				},
			};
			indexes.set(key, entry);
		}
		entry.index.columns.push(
			optionalText(row, "column_name") ?? text(row, "expression"),
		);
	}

	const tables = groupTables({
		columns: columns.rows.map((row) => ({
			table: text(row, "table_name"),
			column: {
				name: text(row, "column_name"),
				type: columnType(text(row, "column_type")),
				nullable: text(row, "is_nullable").toUpperCase() === "YES",
				default: optionalText(row, "column_default"),
			},
		})),
		indexes: [...indexes.values()],
		constraints: constraints.rows.flatMap((row) => {
			const kind = CONSTRAINT_KINDS[text(row, "constraint_type").toUpperCase()];
			if (!kind) return [];
			const constraint = {
				name: text(row, "constraint_name"),
				kind,
				definition: optionalText(row, "check_clause"),
			};
			return [{ table: text(row, "table_name"), constraint }];
		}),
		triggers: triggers.rows.map((row) => ({
			table: text(row, "table_name"),
			trigger: text(row, "trigger_name"),
		})),
	});
	return {
		dialect: "mysql",
		schema: text(current.rows[0] ?? {}, "name"),
		tables,
		enums: [],
	};
};

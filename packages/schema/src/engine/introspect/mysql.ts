import { mysqlForeignKeyTriggerName } from "../validators/derived-names.js";
import { truncateIdentifier } from "../validators/identifiers.js";
import type {
	LiveConstraint,
	LiveForeignKey,
	LiveIndex,
	LiveSchema,
	QueryFn,
} from "./index.js";
import {
	field,
	groupTables,
	optionalText,
	readRegistry,
	text,
} from "./rows.js";

// Every query reads `database()`, the database unqualified DDL lands in.
const COLUMNS_SQL = `select c.table_name as table_name, c.column_name as column_name,
  c.column_type as column_type, c.is_nullable as is_nullable, c.column_default as column_default,
  c.generation_expression as generation_expression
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

// Foreign key names are unique per database.
const FOREIGN_KEYS_SQL = `select kcu.table_name as table_name, kcu.constraint_name as constraint_name,
  kcu.column_name as column_name, kcu.referenced_table_name as referenced_table_name,
  kcu.referenced_column_name as referenced_column_name,
  rc.delete_rule as delete_rule, rc.update_rule as update_rule
from information_schema.key_column_usage kcu
join information_schema.referential_constraints rc
  on rc.constraint_schema = kcu.constraint_schema and rc.constraint_name = kcu.constraint_name
where kcu.table_schema = database() and kcu.referenced_table_name is not null
order by kcu.table_name, kcu.constraint_name, kcu.ordinal_position`;

const TRIGGERS_SQL = `select event_object_table as table_name, trigger_name as trigger_name,
  action_statement as action_statement
from information_schema.triggers
where trigger_schema = database()
order by event_object_table, trigger_name`;

const CONSTRAINT_KINDS = new Map<string, LiveConstraint["kind"]>([
	["PRIMARY KEY", "primary-key"],
	["UNIQUE", "unique"],
	["FOREIGN KEY", "foreign-key"],
	["CHECK", "check"],
]);

const RULES = new Map<string, LiveForeignKey["onDelete"]>([
	["NO ACTION", "no_action"],
	["RESTRICT", "restrict"],
	["CASCADE", "cascade"],
	["SET NULL", "set_null"],
	["SET DEFAULT", "set_default"],
]);

/**
 * Drops the integer display widths MySQL before 8.0.19 reports; `tinyint(1)` stays, it is how booleans read back.
 * Enum and set labels are respelled with doubled quotes only, the way the generator writes them.
 */
const columnType = (raw: string): string => {
	const labelled = /^(enum|set)\((.*)\)$/is.exec(raw);
	if (labelled?.[1] && labelled[2] !== undefined) {
		// COLUMN_TYPE doubles a quote and backslash-escapes a backslash.
		const labels = [...labelled[2].matchAll(/'((?:[^'\\]|''|\\.)*)'/gs)].map(
			(match) =>
				(match[1] ?? "").replaceAll("''", "'").replaceAll(/\\(.)/gs, "$1"),
		);
		// Labels are case-sensitive data, so only the keyword is lowercased.
		return `${labelled[1].toLowerCase()}(${labels.map((label) => `'${label.replaceAll("'", "''")}'`).join(",")})`;
	}
	const type = raw.toLowerCase();
	if (type.startsWith("tinyint(1)")) return type;
	return type.replace(
		/^(tinyint|smallint|mediumint|int|integer|bigint)\(\d+\)/,
		"$1",
	);
};

/** The action a Senly emulation trigger performs, read off its body; see `renderMysqlForeignKeys`. */
const emulatedAction = (
	operation: "delete" | "update",
	body: string,
): LiveForeignKey["onDelete"] | undefined => {
	if (operation === "delete") {
		if (/^\s*delete\b/i.test(body)) return "cascade";
		if (/^\s*update\b/i.test(body)) return "set_null";
		return undefined;
	}
	const assignments = /^\s*update\b.*?\bset\b(.*?)\bwhere\b/is.exec(body)?.[1];
	if (assignments === undefined) return undefined;
	return /=\s*null\b/i.test(assignments) ? "set_null" : "cascade";
};

export const introspectMysql = async (query: QueryFn): Promise<LiveSchema> => {
	const [current, columns, statistics, constraints, foreignKeyRows, triggers] =
		await Promise.all([
			query("select database() as name"),
			query(COLUMNS_SQL),
			query(STATISTICS_SQL),
			query(CONSTRAINTS_SQL),
			query(FOREIGN_KEYS_SQL),
			query(TRIGGERS_SQL),
		]);
	const registry = await readRegistry(query, columns.rows);

	const triggerBodies = new Map<string, string>();
	for (const row of triggers.rows) {
		triggerBodies.set(
			`${text(row, "table_name")}\u0000${text(row, "trigger_name")}`,
			text(row, "action_statement"),
		);
	}
	// Key column usage holds one row per key part, in key order.
	const foreignKeys = new Map<string, LiveForeignKey>();
	for (const row of foreignKeyRows.rows) {
		const table = text(row, "table_name");
		const name = text(row, "constraint_name");
		const key = `${table}\u0000${name}`;
		let entry = foreignKeys.get(key);
		if (!entry) {
			const referencedTable = text(row, "referenced_table_name");
			// The constraint stays NO ACTION where a trigger on the parent table carries the action.
			const action = (operation: "delete" | "update") => {
				const trigger = truncateIdentifier(
					mysqlForeignKeyTriggerName(table, name, operation),
				);
				const body = triggerBodies.get(`${referencedTable}\u0000${trigger}`);
				const rule = text(row, `${operation}_rule`).toUpperCase();
				const declared = RULES.get(rule);
				if (!declared) throw new Error(`Unknown foreign key rule "${rule}".`);
				return (body && emulatedAction(operation, body)) || declared;
			};
			entry = {
				columns: [],
				referencedTable,
				referencedColumns: [],
				onDelete: action("delete"),
				onUpdate: action("update"),
			};
			foreignKeys.set(key, entry);
		}
		entry.columns.push(text(row, "column_name"));
		entry.referencedColumns.push(text(row, "referenced_column_name"));
	}

	// A partial unique's condition lives in the generated `case when <condition> then 1 else NULL end` column in its key.
	const predicates = new Map<string, string>();
	for (const row of registry.columns) {
		const match = /^\(?case when (.*) then 1 else NULL end\)?$/is.exec(
			optionalText(row, "generation_expression") ?? "",
		);
		if (match?.[1]) {
			predicates.set(
				`${text(row, "table_name")}\u0000${text(row, "column_name")}`,
				match[1],
			);
		}
	}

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
		const part = optionalText(row, "column_name");
		entry.index.columns.push(part ?? text(row, "expression"));
		const predicate =
			part === null ? undefined : predicates.get(`${table}\u0000${part}`);
		if (predicate !== undefined) entry.index.predicate = predicate;
	}

	const tables = groupTables({
		columns: registry.columns.map((row) => ({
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
			const kind = CONSTRAINT_KINDS.get(
				text(row, "constraint_type").toUpperCase(),
			);
			if (!kind) return [];
			const table = text(row, "table_name");
			const name = text(row, "constraint_name");
			const constraint: LiveConstraint = {
				name,
				kind,
				definition: optionalText(row, "check_clause"),
				foreignKey:
					kind === "foreign-key"
						? (foreignKeys.get(`${table}\u0000${name}`) ?? null)
						: null,
			};
			return [{ table, constraint }];
		}),
		triggers: triggers.rows.map((row) => ({
			table: text(row, "table_name"),
			trigger: text(row, "trigger_name"),
			body: text(row, "action_statement"),
		})),
	});
	const live: LiveSchema = {
		dialect: "mysql",
		schema: text(current.rows[0] ?? {}, "name"),
		tables,
		enums: [],
	};
	if (registry.owners) live.owners = registry.owners;
	return live;
};

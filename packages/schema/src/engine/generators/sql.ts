import { toSchemaIR } from "../compiler.js";
import { SchemaError } from "../errors/schema-error.js";
import type {
	ColumnIR,
	DefaultValue,
	Dialect,
	ExpressionIR,
	JsonValue,
	PrintResult,
	ReferentialAction,
	SchemaInput,
	TableIR,
} from "../ir.js";
import { escapeLikeLiteral, parsePortableRegexPattern } from "../patterns.js";
import { registrySQL } from "../registry.js";
import {
	MYSQL_IDENTIFIER_LIMIT,
	mysqlForeignKeyTriggerName,
	mysqlHashColumnName,
	mysqlPredicateColumnName,
	mysqlTruncateGuardConstraintName,
	mysqlTruncateGuardTableName,
	portableDomainCheckName,
} from "../validators/derived-names.js";
import {
	quoteIdentifier,
	truncateIdentifier,
} from "../validators/identifiers.js";
import {
	assertDialect,
	requiredSessionSQL,
	scalarLiteral,
	stringLiteral,
} from "./literals.js";
import type { MysqlKeyPart } from "./mysql-emulation.js";
import {
	expressionColumns,
	MYSQL_INDEX_PREFIX_CHARS,
	mysqlEnumDomainChecks,
	mysqlKeyParts,
	renderColumnType,
	simplifyMysqlPredicate,
} from "./mysql-emulation.js";

export type { MysqlEnumDomainCheck } from "./mysql-emulation.js";
export { mysqlEnumDomainChecks } from "./mysql-emulation.js";

export interface GenerateSQLInput {
	dialect: Dialect;
	schema: SchemaInput;
}

const runtimeTag = (value: JsonValue | bigint | undefined): string =>
	Object.prototype.toString.call(value);

const isBoolean = (value: JsonValue | bigint | undefined): value is boolean =>
	runtimeTag(value) === "[object Boolean]";

const isNumeric = (
	value: JsonValue | bigint | undefined,
): value is number | bigint => {
	const tag = runtimeTag(value);
	return tag === "[object Number]" || tag === "[object BigInt]";
};

const isString = (value: JsonValue | bigint | undefined): value is string =>
	runtimeTag(value) === "[object String]";

const isJsonArray = (value: JsonValue): value is readonly JsonValue[] =>
	Array.isArray(value);

const renderPostgresArrayElement = (
	element: JsonValue | bigint | undefined,
): string => {
	if (element === null || element === undefined) return "NULL";
	if (isBoolean(element)) return element ? "true" : "false";
	if (isNumeric(element)) {
		return String(element);
	}
	const text = isString(element)
		? element
		: (JSON.stringify(element) ?? "null");
	return stringLiteral("postgres", text);
};

const renderPostgresArrayDefault = (
	dialect: Dialect,
	column: ColumnIR,
	value: JsonValue,
): string => {
	const type = renderColumnType(dialect, column);
	if (!isJsonArray(value)) {
		throw new Error(
			`Array column "${column.name}" has a non-array default (${JSON.stringify(value)}). Give it an array default or drop the default.`,
		);
	}
	if (value.length === 0) return `'{}'::${type}`;
	return `ARRAY[${value.map(renderPostgresArrayElement).join(", ")}]::${type}`;
};

export const renderDefault = (
	dialect: Dialect,
	value: DefaultValue,
	column?: ColumnIR,
): string => {
	if (value.kind === "now") {
		if (dialect === "mysql") return "CURRENT_TIMESTAMP(6)";
		return column?.type === "timestamp"
			? "timezone('UTC', statement_timestamp())"
			: "statement_timestamp()";
	}
	if (value.kind === "json") {
		const json = JSON.stringify(value.value) ?? "null";
		if (dialect !== "postgres") return stringLiteral(dialect, json);
		if (column?.array) {
			return renderPostgresArrayDefault(dialect, column, value.value);
		}
		return `${stringLiteral(dialect, json)}::jsonb`;
	}
	if (value.value === null) return "NULL";
	if (isBoolean(value.value)) return value.value ? "true" : "false";
	if (isNumeric(value.value)) {
		return String(value.value);
	}
	return stringLiteral(dialect, value.value);
};

const renderMysqlEnumDomainChecks = (table: TableIR): NamedStatement[] =>
	mysqlEnumDomainChecks(table).map((check) => ({
		name: truncateIdentifier(check.name),
		sql: `constraint ${quoteIdentifier("mysql", check.name)} check (${check.expression})`,
	}));

// MySQL allows only a parenthesised expression default on these types (`ER_BLOB_CANT_HAVE_DEFAULT`).
const MYSQL_EXPRESSION_DEFAULT_TYPES = new Set([
	"json",
	"text",
	"tinytext",
	"mediumtext",
	"longtext",
	"blob",
	"longblob",
	"geometry",
]);

export const renderColumn = (
	dialect: Dialect,
	column: ColumnIR,
	isCompositePrimaryKey = false,
): string => {
	const type = renderColumnType(dialect, column);
	const parts = [quoteIdentifier(dialect, column.name), type];
	if (column.autoIncrement && dialect === "mysql") parts.push("auto_increment");
	if (!column.nullable) parts.push("not null");
	if (column.default) {
		const rendered = renderDefault(dialect, column.default, column);
		parts.push(
			dialect === "mysql" && MYSQL_EXPRESSION_DEFAULT_TYPES.has(column.type)
				? `default (${rendered})`
				: `default ${rendered}`,
		);
	}
	if (column.primaryKey && !isCompositePrimaryKey) parts.push("primary key");
	if (column.unique) parts.push("unique");
	return parts.join(" ");
};

const primaryKeyColumns = (table: TableIR): string[] =>
	Object.values(table.columns)
		.filter((column) => column.primaryKey)
		.map((column) => column.name);

const ARITHMETIC_OPERATORS = new Set(["+", "-", "*", "/"]);

export const renderExpression = (
	dialect: Dialect,
	expression: ExpressionIR,
): string => {
	if (Object.prototype.toString.call(expression) === "[object Object]") {
		const kind: string = expression.kind;
		if (kind === "raw") {
			throw new SchemaError([
				{
					level: "error",
					code: "unsupported_raw_expression",
					message:
						"Raw SQL is not a supported expression node. Use structured expression builders.",
				},
			]);
		}
		if (expression.kind === "binary") {
			const operator: string = expression.operator;
			if (ARITHMETIC_OPERATORS.has(operator)) {
				throw new SchemaError([
					{
						level: "error",
						code: "unportable_arithmetic_expression",
						message: `Arithmetic operator ${operator} is not portable. Compute the derived value in application code.`,
					},
				]);
			}
		}
	}
	const operand = (value: ExpressionIR): string => {
		const rendered = renderExpression(dialect, value);
		return value.kind === "column" || value.kind === "value"
			? rendered
			: `(${rendered})`;
	};

	if (expression.kind === "column")
		return quoteIdentifier(dialect, expression.name);
	if (expression.kind === "value") {
		return scalarLiteral(dialect, expression.value);
	}
	if (expression.kind === "logical") {
		return expression.expressions
			.map((item) => `(${renderExpression(dialect, item)})`)
			.join(` ${expression.operator.toUpperCase()} `);
	}
	if (expression.kind === "not") {
		return `not (${renderExpression(dialect, expression.expression)})`;
	}
	if (expression.kind === "is_null") {
		return `${operand(expression.expression)} is null`;
	}
	if (expression.kind === "is_not_null") {
		return `${operand(expression.expression)} is not null`;
	}
	if (expression.kind === "in" || expression.kind === "not_in") {
		const values = expression.values
			.map((value) => renderExpression(dialect, { kind: "value", value }))
			.join(", ");
		return `${operand(expression.expression)} ${expression.kind === "not_in" ? "not in" : "in"} (${values})`;
	}
	if (expression.kind === "like") {
		// `pattern` is already a LIKE pattern, so it is emitted verbatim; only `matches` needs escaping.
		return `${operand(expression.expression)} like ${stringLiteral(dialect, expression.pattern)}`;
	}
	if (expression.kind === "matches") {
		const parsed = parsePortableRegexPattern(expression.pattern);
		if (parsed) {
			const literal = escapeLikeLiteral(parsed.literal);
			const pattern = parsed.anchoredAtStart ? `${literal}%` : `%${literal}%`;
			return `${operand(expression.expression)} like ${stringLiteral(dialect, pattern)} escape ${stringLiteral(dialect, "!")}`;
		}
		const subject = operand(expression.expression);
		return dialect === "postgres"
			? `${subject} ~ ${stringLiteral(dialect, expression.pattern)}`
			: `regexp_like(${subject}, ${stringLiteral(dialect, `${expression.pattern.slice(0, -1)}(?!(?s:.))`)}, 'c')`;
	}

	return `${operand(expression.left)} ${expression.operator} ${operand(expression.right)}`;
};

const actionSQL = (action: string | undefined): string | undefined => {
	if (!action) return undefined;
	if (action === "set_null") return "set null";
	if (action === "no_action") return "no action";
	return action;
};

const renderPortableDomainChecks = (
	dialect: Dialect,
	table: TableIR,
): NamedStatement[] => {
	const uuidPattern =
		"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";
	const checks: NamedStatement[] = [];
	for (const column of Object.values(table.columns)) {
		const name = quoteIdentifier(dialect, column.name);
		const domainCheck = (expression: string): void => {
			const checkName = portableDomainCheckName(
				table.name,
				column.name,
				column.type,
			);
			checks.push({
				name: truncateIdentifier(checkName),
				sql: `constraint ${quoteIdentifier(dialect, checkName)} check (${expression})`,
			});
		};
		if (column.type === "uuid" && dialect === "mysql") {
			const matches = `regexp_like(${name}, ${stringLiteral(dialect, uuidPattern)}, 'c')`;
			domainCheck(
				`${name} is null or (${name} = lower(${name}) and ${matches})`,
			);
		}
		if (column.type === "boolean" && dialect === "mysql") {
			domainCheck(`${name} is null or ${name} in (false, true)`);
		}
		if (
			dialect === "mysql" &&
			(column.type === "string" || column.type === "text")
		) {
			domainCheck(`${name} is null or locate(char(0), ${name}) = 0`);
		}
		if (column.type === "timestamp") {
			const finite = dialect === "postgres" ? `isfinite(${name}) and ` : "";
			domainCheck(
				`${name} is null or (${finite}${name} >= '1000-01-01 00:00:00.000000' and ${name} <= '9999-12-31 23:59:59.499999')`,
			);
		}
		if (column.type === "timestamptz") {
			const finite = dialect === "postgres" ? `isfinite(${name}) and ` : "";
			const lower =
				dialect === "postgres"
					? "1000-01-01 00:00:00.000000+00"
					: "1000-01-01 00:00:00.000000";
			const upper =
				dialect === "postgres"
					? "9999-12-31 23:59:59.499999+00"
					: "9999-12-31 23:59:59.499999";
			domainCheck(
				`${name} is null or (${finite}${name} >= '${lower}' and ${name} <= '${upper}')`,
			);
		}
		if (column.type === "date") {
			const finite = dialect === "postgres" ? `isfinite(${name}) and ` : "";
			domainCheck(
				`${name} is null or (${finite}${name} >= '1000-01-01' and ${name} <= '9999-12-31')`,
			);
		}
	}
	return checks;
};

/** Every CHECK a table carries, as `constraint <name> check (...)` clauses in `create table` order. */
const renderChecks = (dialect: Dialect, table: TableIR): NamedStatement[] => [
	...table.checks.map((check) => ({
		name: truncateIdentifier(check.name),
		sql: `constraint ${quoteIdentifier(dialect, check.name)} check (${renderExpression(dialect, check.expression)})`,
	})),
	...(dialect === "mysql" ? renderMysqlEnumDomainChecks(table) : []),
	...renderPortableDomainChecks(dialect, table),
];

const renderCreateTable = (
	dialect: Dialect,
	table: TableIR,
	checks: readonly NamedStatement[],
): string => {
	const pkColumns = primaryKeyColumns(table);
	const composite = pkColumns.length > 1;
	const definitions = Object.values(table.columns).map((column) =>
		renderColumn(dialect, column, composite),
	);
	if (composite) {
		definitions.push(
			`primary key (${pkColumns.map((name) => quoteIdentifier(dialect, name)).join(", ")})`,
		);
	}
	definitions.push(...checks.map((check) => check.sql));
	const suffix =
		dialect === "mysql"
			? ") engine=InnoDB row_format=DYNAMIC default character set=utf8mb4 collate=utf8mb4_0900_bin;"
			: ");";
	return [
		`create table ${quoteIdentifier(dialect, table.name)} (`,
		`  ${definitions.join(",\n  ")}`,
		suffix,
	].join("\n");
};
const renderForeignKeys = (
	dialect: Dialect,
	table: TableIR,
): NamedStatement[] =>
	table.foreignKeys.map((foreignKey) => {
		const localColumns = foreignKey.columns
			.map((column) => quoteIdentifier(dialect, column.name))
			.join(", ");
		const targetColumns = foreignKey.references.columns
			.map((column) => quoteIdentifier(dialect, column))
			.join(", ");
		const parts = [
			`alter table ${quoteIdentifier(dialect, table.name)}`,
			`add constraint ${quoteIdentifier(dialect, foreignKey.name)}`,
			`foreign key (${localColumns})`,
			`references ${quoteIdentifier(dialect, foreignKey.references.table)} (${targetColumns})`,
		];
		const onDelete = actionSQL(foreignKey.onDelete);
		const onUpdate = actionSQL(foreignKey.onUpdate);
		if (onDelete) parts.push(`on delete ${onDelete}`);
		if (onUpdate) parts.push(`on update ${onUpdate}`);
		return {
			name: truncateIdentifier(foreignKey.name),
			sql: `${parts.join(" ")};`,
		};
	});

// MySQL refuses SET NULL/CASCADE on columns read by generated columns or CHECKs, and native actions skip
// triggers, so these delete actions run in a parent BEFORE DELETE trigger with the FK as NO ACTION.
const MYSQL_EMULATED_ACTIONS = new Set(["set_null", "cascade"]);

interface MysqlForeignKeys {
	constraints: NamedStatement[];
	/** Named for the trigger, which sits on the parent table. */
	triggers: NamedStatement[];
}

const renderMysqlForeignKeys = (table: TableIR): MysqlForeignKeys => {
	const constraints: NamedStatement[] = [];
	const triggers: NamedStatement[] = [];
	const quotedTable = quoteIdentifier("mysql", table.name);

	for (const foreignKey of table.foreignKeys) {
		const localColumns = foreignKey.columns.map((column) => column.name);
		const selfReferential = foreignKey.references.table === table.name;
		const deleteEmulated =
			!selfReferential && mysqlEmulatesReferentialAction(foreignKey.onDelete);
		const updateEmulated =
			!selfReferential && mysqlEmulatesReferentialAction(foreignKey.onUpdate);
		const parts = [
			`alter table ${quotedTable}`,
			`add constraint ${quoteIdentifier("mysql", foreignKey.name)}`,
			`foreign key (${localColumns.map((column) => quoteIdentifier("mysql", column)).join(", ")})`,
			`references ${quoteIdentifier("mysql", foreignKey.references.table)} (${foreignKey.references.columns.map((column) => quoteIdentifier("mysql", column)).join(", ")})`,
		];
		const onDelete = actionSQL(foreignKey.onDelete);
		const onUpdate = actionSQL(foreignKey.onUpdate);
		if (onDelete && !deleteEmulated) parts.push(`on delete ${onDelete}`);
		if (onUpdate && !updateEmulated) parts.push(`on update ${onUpdate}`);
		constraints.push({
			name: truncateIdentifier(foreignKey.name),
			sql: `${parts.join(" ")};`,
		});

		if (!deleteEmulated && !updateEmulated) continue;
		const pairs = localColumns.map((local, index) => {
			const parentColumn = foreignKey.references.columns[index];
			if (parentColumn === undefined) {
				throw new Error(
					`Foreign key "${foreignKey.name}" on "${table.name}" has mismatched column count.`,
				);
			}
			return {
				local: quoteIdentifier("mysql", local),
				parent: quoteIdentifier("mysql", parentColumn),
			};
		});
		const match = `where ${pairs
			.map(({ local, parent }) => `${local} = old.${parent}`)
			.join(" and ")}`;

		if (deleteEmulated) {
			const body =
				foreignKey.onDelete === "set_null"
					? `update ${quotedTable} set ${pairs.map(({ local }) => `${local} = null`).join(", ")} ${match}`
					: `delete from ${quotedTable} ${match}`;
			const triggerName = mysqlForeignKeyTriggerName(
				table.name,
				foreignKey.name,
				"delete",
			);
			triggers.push({
				name: truncateIdentifier(triggerName),
				sql: `create trigger ${quoteIdentifier("mysql", triggerName)} before delete on ${quoteIdentifier("mysql", foreignKey.references.table)} for each row ${body};`,
			});
		}
		if (updateEmulated) {
			const changed = pairs
				.map(({ parent }) => `not (old.${parent} <=> new.${parent})`)
				.join(" or ");
			const set =
				foreignKey.onUpdate === "set_null"
					? pairs.map(({ local }) => `${local} = null`).join(", ")
					: pairs
							.map(({ local, parent }) => `${local} = new.${parent}`)
							.join(", ");
			const triggerName = mysqlForeignKeyTriggerName(
				table.name,
				foreignKey.name,
				"update",
			);
			triggers.push({
				name: truncateIdentifier(triggerName),
				sql: `create trigger ${quoteIdentifier("mysql", triggerName)} before update on ${quoteIdentifier("mysql", foreignKey.references.table)} for each row update ${quotedTable} set ${set} ${match} and (${changed});`,
			});
		}
	}

	return { constraints, triggers };
};

export interface MysqlEmulatedColumn {
	name: string;
	/** MySQL column type: `tinyint` for a predicate, `binary(32)` for a hash. */
	type: "tinyint" | "binary(32)";
	expression: string;
	/** Columns the expression reads, which a referential action may not write. */
	reads: ReadonlySet<string>;
}

export interface MysqlIndexPlan {
	name: string;
	unique: boolean;
	/** `prefix` is a character count, set only when the part is narrowed. */
	keyParts: { column: string; prefix?: number }[];
	expressions: string[];
	predicate?: string;
	predicateColumn?: string;
}

export interface MysqlTablePlan {
	columns: MysqlEmulatedColumn[];
	indexes: MysqlIndexPlan[];
}

export const mysqlEmulatesReferentialAction = (
	action: ReferentialAction | undefined,
): boolean => action !== undefined && MYSQL_EMULATED_ACTIONS.has(action);

export const planMysqlTable = (table: TableIR): MysqlTablePlan => {
	const columns = new Map<string, MysqlEmulatedColumn>();
	const indexes: MysqlIndexPlan[] = [];

	const claimColumn = (
		generated: MysqlEmulatedColumn,
		source: string,
	): string => {
		const clash = Object.values(table.columns).find(
			(candidate) => candidate.name === generated.name,
		);
		if (clash) {
			throw new Error(
				`MySQL emulation for ${source} on "${table.name}" needs a generated column named "${generated.name}", but the table already declares that column. Rename one of them.`,
			);
		}
		const existing = columns.get(generated.name);
		if (existing && existing.expression !== generated.expression) {
			throw new Error(
				`MySQL emulation for ${source} on "${table.name}" derives the generated column name "${generated.name}", which another index on the same table already derives with a different definition (names are truncated to ${MYSQL_IDENTIFIER_LIMIT} characters). Give one of them a shorter, distinct name.`,
			);
		}
		if (!existing) columns.set(generated.name, generated);
		return generated.name;
	};
	const hashColumn = (columnName: string): string =>
		claimColumn(
			{
				name: mysqlHashColumnName(columnName),
				type: "binary(32)",
				expression: `unhex(sha2(${quoteIdentifier("mysql", columnName)}, 256))`,
				reads: new Set([columnName]),
			},
			`the unique index on "${columnName}"`,
		);

	const keyParts = (
		parts: MysqlKeyPart[],
	): { column: string; prefix?: number }[] =>
		parts.flatMap((part) =>
			part.prefixed
				? [
						{ column: part.column, prefix: MYSQL_INDEX_PREFIX_CHARS },
						...(part.hashed ? [{ column: hashColumn(part.column) }] : []),
					]
				: [{ column: part.column }],
		);

	for (const index of table.indexes) {
		indexes.push({
			name: index.name,
			unique: false,
			keyParts: keyParts(mysqlKeyParts(table, index.columns, false, 0)),
			expressions: (index.expressions ?? []).map((expression) =>
				renderExpression("mysql", expression),
			),
		});
	}

	for (const unique of table.uniques) {
		const keyColumns = new Set(unique.columns.map((column) => column.name));
		const where = unique.where
			? simplifyMysqlPredicate(unique.where, keyColumns)
			: undefined;
		const predicateColumn = where
			? mysqlPredicateColumnName(unique.name)
			: undefined;
		const parts = keyParts(
			mysqlKeyParts(table, unique.columns, true, predicateColumn ? 1 : 0),
		);

		if (where && predicateColumn) {
			parts.push({
				column: claimColumn(
					{
						name: predicateColumn,
						type: "tinyint",
						expression: `case when ${renderExpression("mysql", where)} then 1 else null end`,
						reads: expressionColumns(where),
					},
					`the partial unique index "${unique.name}"`,
				),
			});
		}

		const plannedIndex: MysqlIndexPlan = {
			name: unique.name,
			unique: true,
			keyParts: parts,
			expressions: (unique.expressions ?? []).map((expression) =>
				renderExpression("mysql", expression),
			),
		};
		if (where && predicateColumn) {
			plannedIndex.predicate = renderExpression("mysql", where);
			plannedIndex.predicateColumn = predicateColumn;
		}
		indexes.push(plannedIndex);
	}

	return {
		columns: [...columns.values()],
		indexes,
	};
};

/** One DDL statement for a named object, so a migration can emit only what a live database lacks. */
export interface NamedStatement {
	/** The object's name as the DDL spells it, after truncation. */
	name: string;
	sql: string;
}

export interface IndexStatement extends NamedStatement {
	unique: boolean;
	predicate?: string;
	predicateColumn?: string;
	/** Key column names in order; absent when the key has expressions, which catalogs re-spell. */
	columns?: string[];
}

const keyColumns = (
	columns: readonly string[],
	expressions: readonly unknown[] | undefined,
): string[] | undefined =>
	expressions?.length ? undefined : columns.map(truncateIdentifier);

interface RenderedMysqlTablePlan {
	columns: NamedStatement[];
	indexes: IndexStatement[];
}

const renderMysqlTablePlan = (
	table: TableIR,
	plan: MysqlTablePlan,
): RenderedMysqlTablePlan => {
	const quotedTable = quoteIdentifier("mysql", table.name);
	const keyPart = (part: { column: string; prefix?: number }): string =>
		part.prefix
			? `${quoteIdentifier("mysql", part.column)}(${part.prefix})`
			: quoteIdentifier("mysql", part.column);

	return {
		// Generated columns must exist before any index that keys on them.
		columns: plan.columns.map((column) => ({
			name: truncateIdentifier(column.name),
			sql: `alter table ${quotedTable} add column ${quoteIdentifier("mysql", column.name)} ${column.type} generated always as (${column.expression}) stored;`,
		})),
		indexes: plan.indexes.map((index): IndexStatement => {
			const statement: IndexStatement = {
				name: truncateIdentifier(index.name),
				sql: `create ${index.unique ? "unique " : ""}index ${quoteIdentifier("mysql", index.name)} on ${quotedTable} (${[...index.keyParts.map(keyPart), ...index.expressions].join(", ")});`,
				unique: index.unique,
				columns: keyColumns(
					index.keyParts.map((part) => part.column),
					index.expressions,
				),
			};
			if (index.predicate && index.predicateColumn) {
				statement.predicate = index.predicate;
				statement.predicateColumn = truncateIdentifier(index.predicateColumn);
			}
			return statement;
		}),
	};
};

const renderPostgresIndexes = (table: TableIR): IndexStatement[] => {
	const dialect = "postgres";
	const renderIndexParts = (
		columns: { name: string }[],
		expressions: ExpressionIR[] | undefined,
	) => {
		const parts = [
			...columns.map((column) => quoteIdentifier(dialect, column.name)),
			...(expressions ?? []).map((expression) =>
				renderExpression(dialect, expression),
			),
		];
		return parts.join(", ");
	};
	const renderWhere = (where: ExpressionIR | undefined) =>
		where ? ` where ${renderExpression(dialect, where)}` : "";
	return [
		...table.indexes.map((index): IndexStatement => {
			const statement: IndexStatement = {
				name: truncateIdentifier(index.name),
				sql: `create index ${quoteIdentifier(dialect, index.name)} on ${quoteIdentifier(dialect, table.name)} (${renderIndexParts(index.columns, index.expressions)})${renderWhere(index.where)};`,
				unique: false,
				columns: keyColumns(
					index.columns.map((column) => column.name),
					index.expressions,
				),
			};
			if (index.where) {
				statement.predicate = renderExpression(dialect, index.where);
			}
			return statement;
		}),
		...table.uniques.map((unique): IndexStatement => {
			const statement: IndexStatement = {
				name: truncateIdentifier(unique.name),
				sql: `create unique index ${quoteIdentifier(dialect, unique.name)} on ${quoteIdentifier(dialect, table.name)} (${renderIndexParts(unique.columns, unique.expressions)})${renderWhere(unique.where)};`,
				unique: true,
				columns: keyColumns(
					unique.columns.map((column) => column.name),
					unique.expressions,
				),
			};
			if (unique.where) {
				statement.predicate = renderExpression(dialect, unique.where);
			}
			return statement;
		}),
	];
};

/** Emits the sentinel table that makes MySQL reject TRUNCATE; throws when the table has no candidate key. */
export const renderMysqlTruncateGuard = (table: TableIR): string[] => {
	const guard = table.mutationGuard;
	if (!guard?.operations.includes("delete")) {
		return [];
	}
	const columns = Object.values(table.columns);
	let candidate = columns.filter((column) => column.primaryKey);
	if (candidate.length === 0) {
		const inline = columns.find((column) => column.unique);
		if (inline) candidate = [inline];
	}
	if (candidate.length === 0) {
		const unique = table.uniques.find(
			(entry) =>
				entry.columns.length > 0 &&
				!entry.where &&
				!(entry.expressions?.length ?? 0),
		);
		if (unique) {
			candidate = unique.columns
				.map((reference) =>
					columns.find((column) => column.name === reference.name),
				)
				.filter((column): column is ColumnIR => column !== undefined);
		}
	}
	if (candidate.length === 0) {
		throw new Error(
			`Mutation guard "${table.name}.${guard.name}" requires a candidate key for MySQL TRUNCATE enforcement.`,
		);
	}
	const sentinel = quoteIdentifier(
		"mysql",
		mysqlTruncateGuardTableName(table.name),
	);
	const keyNames = candidate.map((_, index) => `key_${index}`);
	const definitions = candidate.map(
		(column, index) =>
			`${quoteIdentifier("mysql", `key_${index}`)} ${renderColumnType("mysql", column)}`,
	);
	definitions.push(
		`constraint ${quoteIdentifier("mysql", mysqlTruncateGuardConstraintName(table.name))} foreign key (${keyNames.map((name) => quoteIdentifier("mysql", name)).join(", ")}) references ${quoteIdentifier("mysql", table.name)} (${candidate.map((column) => quoteIdentifier("mysql", column.name)).join(", ")})`,
	);
	return [
		`drop table if exists ${sentinel};`,
		`create table ${sentinel} (\n  ${definitions.join(",\n  ")}\n) engine=InnoDB default character set=utf8mb4 collate=utf8mb4_0900_bin;`,
	];
};

/** PostgreSQL enum types the tables use, first declaration wins; MySQL has none. */
export const renderEnumTypes = (
	dialect: Dialect,
	tables: readonly TableIR[],
): (NamedStatement & { labels: readonly string[] })[] => {
	if (dialect !== "postgres") return [];

	const byName = new Map<string, readonly string[]>();
	for (const table of tables) {
		for (const column of Object.values(table.columns)) {
			const name = column.enumName;
			const values = column.enumValues;
			if (!name || !values?.length || byName.has(name)) continue;
			byName.set(name, values);
		}
	}

	return [...byName.entries()].map(([name, values]) => {
		const labels = values
			.map((value) => stringLiteral(dialect, value))
			.join(", ");
		return {
			name: truncateIdentifier(name),
			sql: `create type ${quoteIdentifier(dialect, name)} as enum (${labels});`,
			labels: values,
		};
	});
};

/** One table's DDL in the pieces `generateSQL` orders; a migration emits only the pieces a live table lacks. */
export interface TableSQL {
	initialRows: string[];
	create: string;
	/** `constraint <name> check (...)` clauses, already inlined in `create`. */
	checks: NamedStatement[];
	/** MySQL generated columns that emulate keys; they run before the indexes that key on them. */
	columns: NamedStatement[];
	indexes: IndexStatement[];
	/** Run after every table exists. */
	foreignKeys: NamedStatement[];
	/** MySQL triggers emulating referential actions, created on the parent table; they run after every foreign key. */
	triggers: NamedStatement[];
}

const renderInitialRows = (dialect: Dialect, table: TableIR): string[] => {
	const rows = table.initialRows;
	if (!rows?.length) return [];
	const columns = Object.values(table.columns).map((column) => column.name);
	const names = columns
		.map((column) => quoteIdentifier(dialect, column))
		.join(", ");
	const values = rows.map((row) => {
		if (Object.keys(row).length !== columns.length)
			throw new Error("invalid_initial_row");
		const literals = columns.map((column) => {
			const value = row[column];
			if (!Object.hasOwn(row, column) || value === undefined)
				throw new Error("invalid_initial_row");
			return scalarLiteral(dialect, value);
		});
		return `(${literals.join(", ")})`;
	});
	return [
		`insert into ${quoteIdentifier(dialect, table.name)} (${names}) values ${values.join(", ")};`,
	];
};

/** Renders a compiled table; `generateSQL` is these pieces for every table plus the session and enum types. */
export const renderTableSQL = (dialect: Dialect, table: TableIR): TableSQL => {
	const checks = renderChecks(dialect, table);
	if (dialect === "mysql") {
		const plan = renderMysqlTablePlan(table, planMysqlTable(table));
		const foreignKeys = renderMysqlForeignKeys(table);
		return {
			create: renderCreateTable(dialect, table, checks),
			initialRows: renderInitialRows(dialect, table),
			checks,
			columns: plan.columns,
			indexes: plan.indexes,
			foreignKeys: foreignKeys.constraints,
			triggers: foreignKeys.triggers,
		};
	}
	return {
		create: renderCreateTable(dialect, table, checks),
		initialRows: renderInitialRows(dialect, table),
		checks,
		columns: [],
		indexes: renderPostgresIndexes(table),
		foreignKeys: renderForeignKeys(dialect, table),
		triggers: [],
	};
};

/** Compiles the schema and emits ordered DDL for one dialect; throws on an unsupported dialect or invalid schema. */
export const generateSQL = (input: GenerateSQLInput): PrintResult => {
	assertDialect(input.dialect);
	const schema = toSchemaIR(input.schema);
	const tables = schema.tables.map((table) =>
		renderTableSQL(input.dialect, table),
	);

	return {
		dialect: input.dialect,
		sql: [
			...requiredSessionSQL(input.dialect),
			...renderEnumTypes(input.dialect, schema.tables).map(
				(entry) => entry.sql,
			),
			...tables.flatMap((table) => [
				table.create,
				...table.initialRows,
				...table.columns.map((entry) => entry.sql),
				...table.indexes.map((entry) => entry.sql),
			]),
			...tables.flatMap((table) => table.foreignKeys.map((entry) => entry.sql)),
			// Triggers last: both the child and the referenced table must exist.
			...tables.flatMap((table) => table.triggers.map((entry) => entry.sql)),
			...registrySQL(input.dialect, schema.tables),
		],
	};
};

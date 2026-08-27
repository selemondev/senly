import { toSchemaIR } from "@/engine/compiler";
import { SchemaError } from "@/engine/errors/schema-error";
import type {
	ColumnIR,
	DefaultValue,
	Dialect,
	ExpressionIR,
	PrintResult,
	ReferentialAction,
	SchemaInput,
	TableIR,
} from "@/engine/ir";
import {
	escapeLikeLiteral,
	parsePortableRegexPattern,
} from "@/engine/patterns";
import {
	MYSQL_IDENTIFIER_LIMIT,
	mysqlForeignKeyTriggerName,
	mysqlHashColumnName,
	mysqlPredicateColumnName,
	mysqlTruncateGuardConstraintName,
	mysqlTruncateGuardTableName,
	portableDomainCheckName,
} from "@/engine/validators/derived-names";
import { quoteIdentifier } from "@/engine/validators/identifiers";
import {
	assertDialect,
	requiredSessionSQL,
	scalarLiteral,
	stringLiteral,
} from "./literals";
import type { MysqlKeyPart } from "./mysql-emulation";
import {
	expressionColumns,
	MYSQL_INDEX_PREFIX_CHARS,
	mysqlEnumDomainChecks,
	mysqlKeyParts,
	renderColumnType,
	simplifyMysqlPredicate,
} from "./mysql-emulation";

export type { MysqlEnumDomainCheck } from "./mysql-emulation";
export { mysqlEnumDomainChecks } from "./mysql-emulation";

export interface GenerateSQLInput {
	dialect: Dialect;
	schema: SchemaInput;
}

const renderPostgresArrayElement = (element: unknown): string => {
	if (element === null || element === undefined) return "NULL";
	if (typeof element === "boolean") return element ? "true" : "false";
	if (typeof element === "number" || typeof element === "bigint") {
		return String(element);
	}
	const text =
		typeof element === "string" ? element : (JSON.stringify(element) ?? "null");
	return stringLiteral("postgres", text);
};

const renderPostgresArrayDefault = (
	dialect: Dialect,
	column: ColumnIR,
	value: unknown,
): string => {
	const type = renderColumnType(dialect, column);
	if (!Array.isArray(value)) {
		throw new Error(
			`Array column "${column.name}" has a non-array default (${JSON.stringify(value)}). Give it an array default or drop the default.`,
		);
	}
	if (value.length === 0) return `'{}'::${type}`;
	return `ARRAY[${value.map(renderPostgresArrayElement).join(", ")}]::${type}`;
};

const renderDefault = (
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
	if (typeof value.value === "boolean") return value.value ? "true" : "false";
	if (typeof value.value === "number" || typeof value.value === "bigint") {
		return String(value.value);
	}
	return stringLiteral(dialect, value.value);
};

const renderMysqlEnumDomainChecks = (table: TableIR): string[] =>
	mysqlEnumDomainChecks(table).map(
		(check) =>
			`constraint ${quoteIdentifier("mysql", check.name)} check (${check.expression})`,
	);

/**
 * MySQL rejects a *literal* default on a BLOB/TEXT/JSON/GEOMETRY column
 * (`ER_BLOB_CANT_HAVE_DEFAULT`) and accepts only an **expression** default,
 * which is written parenthesised: `default ('[]')` rather than `default '[]'`.
 * Postgres has no such rule, so this is a MySQL-only wrapper.
 */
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

const renderColumn = (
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

/** The physical names of a table's primary-key columns, in declaration order. */
const primaryKeyColumns = (table: TableIR): string[] =>
	Object.values(table.columns)
		.filter((column) => column.primaryKey)
		.map((column) => column.name);

export const renderExpression = (
	dialect: Dialect,
	expression: ExpressionIR,
): string => {
	const runtimeNode: unknown = expression;
	if (runtimeNode !== null && typeof runtimeNode === "object") {
		if ("kind" in runtimeNode && runtimeNode.kind === "raw") {
			throw new SchemaError([
				{
					level: "error",
					code: "unsupported_raw_expression",
					message:
						"Raw SQL is not a supported expression node. Use structured expression builders.",
				},
			]);
		}
		if (
			"kind" in runtimeNode &&
			runtimeNode.kind === "binary" &&
			"operator" in runtimeNode &&
			typeof runtimeNode.operator === "string" &&
			(runtimeNode.operator === "+" ||
				runtimeNode.operator === "-" ||
				runtimeNode.operator === "*" ||
				runtimeNode.operator === "/")
		) {
			throw new SchemaError([
				{
					level: "error",
					code: "unportable_arithmetic_expression",
					message: `Arithmetic operator ${runtimeNode.operator} is not portable. Compute the derived value in application code.`,
				},
			]);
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
		const literal = escapeLikeLiteral(expression.pattern);
		const pattern = `%${literal}%`;
		return `${operand(expression.expression)} like ${stringLiteral(dialect, pattern)} escape ${stringLiteral(dialect, "!")}`;
	}
	if (expression.kind === "matches") {
		const parsed = parsePortableRegexPattern(expression.pattern);
		if (parsed) {
			const literal = escapeLikeLiteral(parsed.literal);
			const pattern = parsed.anchoredAtStart ? `${literal}%` : `%${literal}%`;
			return `${operand(expression.expression)} like ${stringLiteral(dialect, pattern)} escape ${stringLiteral(dialect, "!")}`;
		}
		const operator = dialect === "postgres" ? "~" : "regexp";
		return `${operand(expression.expression)} ${operator} ${renderExpression(dialect, { kind: "value", value: expression.pattern })}`;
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
): string[] => {
	const uuidPattern =
		"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";
	const checks: string[] = [];
	for (const column of Object.values(table.columns)) {
		const name = quoteIdentifier(dialect, column.name);
		const domainCheck = (expression: string): void => {
			checks.push(
				`constraint ${quoteIdentifier(dialect, portableDomainCheckName(table.name, column.name, column.type))} check (${expression})`,
			);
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

const renderCreateTable = (dialect: Dialect, table: TableIR): string => {
	const pkColumns = primaryKeyColumns(table);
	const composite = pkColumns.length > 1;
	const definitions = Object.values(table.columns).map((column) =>
		renderColumn(dialect, column, composite),
	);
	// A composite primary key is one table-level constraint over every
	// primary-key column, in declaration order.
	if (composite) {
		definitions.push(
			`primary key (${pkColumns.map((name) => quoteIdentifier(dialect, name)).join(", ")})`,
		);
	}
	for (const check of table.checks) {
		definitions.push(
			`constraint ${quoteIdentifier(dialect, check.name)} check (${renderExpression(dialect, check.expression)})`,
		);
	}
	if (dialect === "mysql") {
		definitions.push(...renderMysqlEnumDomainChecks(table));
	}
	definitions.push(...renderPortableDomainChecks(dialect, table));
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
const renderForeignKeys = (dialect: Dialect, table: TableIR): string[] =>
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
		return `${parts.join(" ")};`;
	});

/* ─────────────── MySQL referential-action portability ───────────────
 *
 * MySQL refuses a `SET NULL` / `CASCADE` referential action on a column that a
 * generated column (`ER_CANNOT_ADD_FOREIGN`) or a CHECK constraint
 * (`ER_CHECK_CONSTRAINT_CLAUSE_USING_FK_REFER_ACTION_COLUMN`) reads, because
 * the action writes the column behind the expression's back.
 *
 * Dropping the action would silently degrade referential integrity, and
 * dropping the constraint would silently degrade data integrity. Neither is
 * necessary: the action is instead performed explicitly by a `BEFORE DELETE`
 * trigger on the *referenced* table, and the foreign key is emitted with no
 * action (MySQL's default, `NO ACTION`). By the time the parent row is deleted
 * the children have already been nulled/removed, so the delete succeeds exactly
 * as it would under a native action — and, because the write is an ordinary
 * `UPDATE`/`DELETE`, generated columns recompute and CHECK constraints are
 * evaluated, which is precisely Postgres' behaviour and what a native MySQL
 * action would have skipped.
 *
 * Every MySQL `CASCADE` and `SET NULL` delete action is emitted through this
 * trigger path, not only actions blocked by generated columns or CHECKs.
 * Trigger-issued child writes fire their own triggers, so multi-level cascades
 * retain the same transitive behavior. Native MySQL referential actions do not
 * fire triggers and therefore cannot be mixed into that chain safely.
 */
const MYSQL_EMULATED_ACTIONS = new Set(["set_null", "cascade"]);

interface MysqlForeignKeys {
	/** `ALTER TABLE ... ADD CONSTRAINT` statements. */
	constraints: string[];
	/** `CREATE TRIGGER` statements emulating actions MySQL cannot express. */
	triggers: string[];
}

const renderMysqlForeignKeys = (table: TableIR): MysqlForeignKeys => {
	const constraints: string[] = [];
	const triggers: string[] = [];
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
		constraints.push(`${parts.join(" ")};`);

		if (!deleteEmulated && !updateEmulated) continue;
		const pairs = localColumns.map((local, index) => ({
			local: quoteIdentifier("mysql", local),
			parent: quoteIdentifier(
				"mysql",
				foreignKey.references.columns[index] as string,
			),
		}));
		const match = `where ${pairs
			.map(({ local, parent }) => `${local} = old.${parent}`)
			.join(" and ")}`;

		if (deleteEmulated) {
			const body =
				foreignKey.onDelete === "set_null"
					? `update ${quotedTable} set ${pairs.map(({ local }) => `${local} = null`).join(", ")} ${match}`
					: `delete from ${quotedTable} ${match}`;
			triggers.push(
				`create trigger ${quoteIdentifier("mysql", mysqlForeignKeyTriggerName(table.name, foreignKey.name, "delete"))} before delete on ${quoteIdentifier("mysql", foreignKey.references.table)} for each row ${body};`,
			);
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
			triggers.push(
				`create trigger ${quoteIdentifier("mysql", mysqlForeignKeyTriggerName(table.name, foreignKey.name, "update"))} before update on ${quoteIdentifier("mysql", foreignKey.references.table)} for each row update ${quotedTable} set ${set} ${match} and (${changed});`,
			);
		}
	}

	return { constraints, triggers };
};

/** A stored generated column the MySQL emulation adds to a table. */
export interface MysqlEmulatedColumn {
	name: string;
	/** MySQL column type: `tinyint` for a predicate, `binary(32)` for a hash. */
	type: "tinyint" | "binary(32)";
	/** Body of the `generated always as (...)` clause. */
	expression: string;
	/** Columns the expression reads — a referential action may not write these. */
	reads: ReadonlySet<string>;
}

/** One index as MySQL will actually be asked to create it. */
export interface MysqlIndexPlan {
	name: string;
	unique: boolean;
	/** Key parts in order; `prefix` is a character count when the part is narrowed. */
	keyParts: { column: string; prefix?: number }[];
	/** Rendered expression key parts declared on the index, if any. */
	expressions: string[];
}

/**
 * The MySQL shape of one table: the generated columns its emulation needs, and
 * the indexes as MySQL will see them.
 */
export interface MysqlTablePlan {
	columns: MysqlEmulatedColumn[];
	indexes: MysqlIndexPlan[];
}

/** Whether MySQL lowers this writing action through parent-trigger DML. */
export const mysqlEmulatesReferentialAction = (
	action: ReferentialAction | undefined,
): boolean => action !== undefined && MYSQL_EMULATED_ACTIONS.has(action);

export const planMysqlTable = (table: TableIR): MysqlTablePlan => {
	const columns = new Map<string, MysqlEmulatedColumn>();
	const indexes: MysqlIndexPlan[] = [];

	/**
	 * Reserve the name of a generated column the emulation needs.
	 */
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

		indexes.push({
			name: unique.name,
			unique: true,
			keyParts: parts,
			expressions: (unique.expressions ?? []).map((expression) =>
				renderExpression("mysql", expression),
			),
		});
	}

	return {
		columns: [...columns.values()],
		indexes,
	};
};

/** The plan rendered as DDL: generated columns first, then the indexes. */
const renderMysqlTablePlan = (
	table: TableIR,
	plan: MysqlTablePlan,
): string[] => {
	const quotedTable = quoteIdentifier("mysql", table.name);
	const keyPart = (part: { column: string; prefix?: number }): string =>
		part.prefix
			? `${quoteIdentifier("mysql", part.column)}(${part.prefix})`
			: quoteIdentifier("mysql", part.column);

	return [
		// Generated columns must exist before any index that keys on them.
		...plan.columns.map(
			(column) =>
				`alter table ${quotedTable} add column ${quoteIdentifier("mysql", column.name)} ${column.type} generated always as (${column.expression}) stored;`,
		),
		...plan.indexes.map(
			(index) =>
				`create ${index.unique ? "unique " : ""}index ${quoteIdentifier("mysql", index.name)} on ${quotedTable} (${[...index.keyParts.map(keyPart), ...index.expressions].join(", ")});`,
		),
	];
};

const renderIndexes = (dialect: Dialect, table: TableIR): string[] => {
	if (dialect === "mysql") {
		return renderMysqlTablePlan(table, planMysqlTable(table));
	}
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
		...table.indexes.map(
			(index) =>
				`create index ${quoteIdentifier(dialect, index.name)} on ${quoteIdentifier(dialect, table.name)} (${renderIndexParts(index.columns, index.expressions)})${renderWhere(index.where)};`,
		),
		...table.uniques.map(
			(unique) =>
				`create unique index ${quoteIdentifier(dialect, unique.name)} on ${quoteIdentifier(dialect, table.name)} (${renderIndexParts(unique.columns, unique.expressions)})${renderWhere(unique.where)};`,
		),
	];
};

/**
 * `CREATE TYPE ... AS ENUM` for every named enum a Postgres column references,
 * emitted before the tables that use it.
 *
 * Without these the file referenced enum types nothing had declared, so it
 * failed on the FIRST table and created zero of them — the whole artifact was
 * unexecutable while still being offered as a CLI output target.
 *
 * MySQL has no standalone enum type: it declares the members inline in the
 * column (`enum('A','B')`, see {@link renderMysqlEnumType}), so it needs
 * nothing here. This comment used to claim that while `renderColumnType` was
 * in fact emitting `varchar` for MySQL enums — the divergence it was asserting
 * had been handled.
 */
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
			`${quoteIdentifier("mysql", keyNames[index] as string)} ${renderColumnType("mysql", column)}`,
	);
	definitions.push(
		`constraint ${quoteIdentifier("mysql", mysqlTruncateGuardConstraintName(table.name))} foreign key (${keyNames.map((name) => quoteIdentifier("mysql", name)).join(", ")}) references ${quoteIdentifier("mysql", table.name)} (${candidate.map((column) => quoteIdentifier("mysql", column.name)).join(", ")})`,
	);
	return [
		`drop table if exists ${sentinel};`,
		`create table ${sentinel} (\n  ${definitions.join(",\n  ")}\n) engine=InnoDB default character set=utf8mb4 collate=utf8mb4_0900_bin;`,
	];
};

const renderEnumTypes = (dialect: Dialect, tables: TableIR[]): string[] => {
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
		return `create type ${quoteIdentifier(dialect, name)} as enum (${labels});`;
	});
};

export const generateSQL = (input: GenerateSQLInput): PrintResult => {
	assertDialect(input.dialect);
	const schema = toSchemaIR(input.schema);

	if (input.dialect === "mysql") {
		const plans = new Map(
			schema.tables.map((table) => [table.name, planMysqlTable(table)]),
		);
		const empty: MysqlTablePlan = {
			columns: [],
			indexes: [],
		};
		const foreignKeys = schema.tables.map((table) =>
			renderMysqlForeignKeys(table),
		);
		return {
			dialect: input.dialect,
			sql: [
				...requiredSessionSQL("mysql"),
				...schema.tables.flatMap((table) => [
					renderCreateTable("mysql", table),
					...renderMysqlTablePlan(table, plans.get(table.name) ?? empty),
				]),
				...foreignKeys.flatMap((entry) => entry.constraints),
				// Triggers last: both the child and the referenced table must exist.
				...foreignKeys.flatMap((entry) => entry.triggers),
			],
		};
	}

	return {
		dialect: input.dialect,
		sql: [
			...requiredSessionSQL("postgres"),
			...renderEnumTypes(input.dialect, schema.tables),
			...schema.tables.flatMap((table) => [
				renderCreateTable(input.dialect, table),
				...renderIndexes(input.dialect, table),
			]),
			...schema.tables.flatMap((table) =>
				renderForeignKeys(input.dialect, table),
			),
		],
	};
};

import { utf8ByteLength } from "../../internal/utf8.js";
import {
	expressionColumns,
	mysqlColumnHasDomainCheck,
	mysqlKeyBytes,
	simplifyMysqlPredicate,
} from "../generators/mysql-emulation.js";
import type {
	ColumnIR,
	ExpressionIR,
	ExpressionValue,
	JsonValue,
	MutationGuardIR,
	SchemaIssue,
	TableIR,
} from "../ir.js";
import { isPortableRegexPattern, isPortableSqlText } from "../patterns.js";
import { validateDerivedNames } from "./derived-names.js";
import {
	tableExpressionRoots,
	validateExpressionArity,
	validateExpressionGraphs,
} from "./expression-structure.js";
import {
	isDangerousObjectKey,
	truncateIdentifier,
	validateIdentifier,
} from "./identifiers.js";
import { stable } from "./stable.js";

const PLAIN_DECIMAL = /^-?(\d+)(?:\.(\d+))?$/;
const INTEGER_MIN = -2_147_483_648;
const INTEGER_MAX = 2_147_483_647;
const BIGINT_MIN = -9_223_372_036_854_775_808n;
const BIGINT_MAX = 9_223_372_036_854_775_807n;

export const decimalLiteralFits = (
	value: string,
	precision: number | undefined,
	scale: number | undefined,
): boolean => {
	const match = PLAIN_DECIMAL.exec(value);
	if (
		!match ||
		precision === undefined ||
		scale === undefined ||
		!Number.isInteger(precision) ||
		!Number.isInteger(scale) ||
		precision < 1 ||
		scale < 0 ||
		scale > precision
	) {
		return false;
	}
	const integerDigits = (match[1] ?? "").replace(/^0+/, "").length;
	const fractionalDigits = (match[2] ?? "").replace(/0+$/, "").length;
	return integerDigits <= precision - scale && fractionalDigits <= scale;
};
const UUID_LITERAL =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PORTABLE_DATE_LITERAL = /^\d{4}-\d{2}-\d{2}$/;

const isPortableDateLiteral = (value: string): boolean => {
	if (
		!PORTABLE_DATE_LITERAL.test(value) ||
		value < "1000-01-01" ||
		value > "9999-12-31"
	) {
		return false;
	}
	const parsed = new Date(`${value}T00:00:00.000Z`);
	return (
		!Number.isNaN(parsed.valueOf()) &&
		parsed.toISOString().slice(0, 10) === value
	);
};
const fitsCharacterLimit = (value: string, limit: number): boolean => {
	let count = 0;
	for (const _character of value) {
		count += 1;
		if (count > limit) return false;
	}
	return true;
};

type LiteralDomainContext = "default" | "expression" | "guard";

const isStringValue = (value: ExpressionValue): value is string =>
	Object(value) !== value &&
	Object.prototype.toString.call(value) === "[object String]";

const isBooleanValue = (value: ExpressionValue): value is boolean =>
	value === true || value === false;

const isNumberValue = (value: ExpressionValue): value is number =>
	Number.isFinite(value) ||
	Number.isNaN(value) ||
	value === Infinity ||
	value === -Infinity;

const isNonFiniteNumber = (value: ExpressionValue): boolean =>
	Number.isNaN(value) || value === Infinity || value === -Infinity;

const isSafeIntegerValue = (value: ExpressionValue): value is number =>
	Number.isSafeInteger(value);

const isFiniteNumberValue = (value: ExpressionValue): value is number =>
	Number.isFinite(value);

const isBigIntValue = (value: ExpressionValue): value is bigint =>
	Object(value) !== value &&
	Object.prototype.toString.call(value) === "[object BigInt]";

const isUnknownString = (value: unknown): value is string =>
	Object(value) !== value &&
	Object.prototype.toString.call(value) === "[object String]";

const isUnknownObject = (value: unknown): value is object =>
	Object(value) === value && !(value instanceof Function);

const isStringPropertyKey = (key: PropertyKey): key is string =>
	Object.prototype.toString.call(key) === "[object String]";

const literalMatchesColumnDomain = (
	column: ColumnIR,
	value: ExpressionValue,
	context: LiteralDomainContext = "expression",
): boolean => {
	if (value === null) return context === "expression";
	if (column.type === "string") {
		return (
			isStringValue(value) &&
			isPortableSqlText(value) &&
			(context === "expression" ||
				fitsCharacterLimit(value, column.length ?? 191))
		);
	}
	if (column.type === "text") {
		return (
			context !== "default" && isStringValue(value) && isPortableSqlText(value)
		);
	}
	if (column.type === "uuid") {
		return isStringValue(value) && UUID_LITERAL.test(value);
	}
	if (column.type === "integer") {
		if (!isSafeIntegerValue(value)) return false;
		return (
			context === "expression" || (value >= INTEGER_MIN && value <= INTEGER_MAX)
		);
	}
	if (column.type === "bigint") {
		if (isBigIntValue(value)) {
			return (
				context === "expression" || (value >= BIGINT_MIN && value <= BIGINT_MAX)
			);
		}
		return context === "expression" && isSafeIntegerValue(value);
	}
	if (column.type === "id") {
		if (context === "default") return false;
		if (isBigIntValue(value)) {
			return (
				context === "expression" || (value >= BIGINT_MIN && value <= BIGINT_MAX)
			);
		}
		return context === "expression" && isSafeIntegerValue(value);
	}
	if (column.type === "decimal") {
		return (
			(isStringValue(value) &&
				decimalLiteralFits(value, column.precision, column.scale)) ||
			(context === "expression" && isFiniteNumberValue(value))
		);
	}
	if (column.type === "boolean") return isBooleanValue(value);
	if (column.type === "enum") {
		return (
			isStringValue(value) &&
			isPortableSqlText(value) &&
			(column.enumValues ?? []).includes(value)
		);
	}
	if (column.type === "date") {
		return (
			context !== "default" &&
			isStringValue(value) &&
			isPortableDateLiteral(value)
		);
	}
	return false;
};

const expressionColumnsOf = (expression: ExpressionIR): string[] => [
	...expressionColumns(expression),
];

// `senly_` names are reserved for derived objects; an authored one collides or is hidden from the oracle's drift check.
const validateReservedPrefix = (
	issues: SchemaIssue[],
	name: string,
	context: { table: string; column?: string },
): void => {
	if (!name.startsWith("senly_")) return;
	issues.push({
		level: "error",
		code: "reserved_identifier_prefix",
		message:
			`The "senly_" prefix is reserved for objects this package derives ` +
			`(guard triggers, emulation columns, enum checks). Rename "${name}".`,
		table: context.table,
		column: context.column,
	});
};

const isRawExpression = (expression: ExpressionIR): boolean => {
	if (
		Object(expression) !== expression ||
		expression instanceof Function ||
		!("kind" in expression)
	) {
		return false;
	}
	const kind: string = expression.kind;
	return kind === "raw";
};

const isPortableJsonValue = (root: unknown): root is JsonValue => {
	const stack: unknown[] = [root];
	const seen = new WeakSet<object>();

	while (stack.length > 0) {
		const value = stack.pop();
		if (value === null || value === true || value === false) {
			continue;
		}
		if (isUnknownString(value)) {
			if (isPortableSqlText(value)) continue;
			return false;
		}
		if (Number.isFinite(value)) {
			continue;
		}
		if (!isUnknownObject(value) || seen.has(value)) return false;
		seen.add(value);

		if (Array.isArray(value)) {
			for (let index = 0; index < value.length; index += 1) {
				if (!(index in value)) return false;
				stack.push(value[index]);
			}
			continue;
		}

		const prototype = Object.getPrototypeOf(value);
		if (prototype !== Object.prototype && prototype !== null) return false;
		const descriptors = Object.getOwnPropertyDescriptors(value);
		const keys = Reflect.ownKeys(descriptors);
		if (
			keys.some((key) => !isStringPropertyKey(key) || !isPortableSqlText(key))
		) {
			return false;
		}
		for (const descriptor of Object.values(descriptors)) {
			if (!descriptor.enumerable || !("value" in descriptor)) return false;
			stack.push(descriptor.value);
		}
	}

	return true;
};

const validateColumnDefinition = (
	issues: SchemaIssue[],
	table: TableIR,
	propertyName: string,
	column: ColumnIR,
): void => {
	validateIdentifier(
		issues,
		column.name,
		"invalid_column_name",
		`Invalid column name "${column.name}".`,
		{
			table: table.name,
			column: column.name,
		},
	);
	validateReservedPrefix(issues, column.name, {
		table: table.name,
		column: column.name,
	});
	if (isDangerousObjectKey(propertyName)) {
		issues.push({
			level: "error",
			code: "unsafe_column_property",
			message: `Unsafe column property "${propertyName}" is not allowed.`,
			table: table.name,
			column: propertyName,
		});
	}
	if (column.array) {
		issues.push({
			level: "error",
			code: "unsupported_array_column",
			message: `Column "${column.name}" is an SQL array. PostgreSQL enforces an element type while MySQL stores an unconstrained JSON document, so the databases accept different writes. Use json().$type<T[]>() when JSON-array storage is intended.`,
			table: table.name,
			column: column.name,
		});
	}
	if (
		column.type === "string" &&
		(!Number.isInteger(column.length) ||
			!column.length ||
			column.length < 1 ||
			column.length > 65_535)
	) {
		issues.push({
			level: "error",
			code: "invalid_string_length",
			message: `Column "${column.name}" must declare a portable string length between 1 and 65535.`,
			table: table.name,
			column: column.name,
		});
	}
	if (
		column.type === "decimal" &&
		(!column.precision ||
			column.precision < 1 ||
			column.precision > 65 ||
			!Number.isInteger(column.precision))
	) {
		issues.push({
			level: "error",
			code: "invalid_decimal_precision",
			message: `Column "${column.name}" must declare decimal precision as an integer between 1 and 65.`,
			table: table.name,
			column: column.name,
		});
	}
	if (
		column.type === "decimal" &&
		(column.scale === undefined ||
			column.scale < 0 ||
			column.scale > 30 ||
			!Number.isInteger(column.scale))
	) {
		issues.push({
			level: "error",
			code: "invalid_decimal_scale",
			message: `Column "${column.name}" must declare decimal scale as an integer between 0 and 30.`,
			table: table.name,
			column: column.name,
		});
	}
	if (
		column.type === "decimal" &&
		Number.isInteger(column.precision) &&
		Number.isInteger(column.scale) &&
		column.scale !== undefined &&
		column.precision !== undefined &&
		column.scale > column.precision
	) {
		issues.push({
			level: "error",
			code: "invalid_decimal_scale",
			message: `Column "${column.name}" cannot declare decimal scale greater than precision.`,
			table: table.name,
			column: column.name,
		});
	}
	if (column.type === "enum") {
		const values = column.enumValues ?? [];
		// PostgreSQL caps enum labels at 63 bytes; the length check below misses it because `length` comes from the values.
		for (const value of values) {
			const size = utf8ByteLength(String(value));
			if (size <= 63) continue;
			issues.push({
				level: "error",
				code: "invalid_enum_value_length",
				message: `Column "${column.name}" declares the enum label "${String(value).slice(0, 24)}…" at ${size} bytes. PostgreSQL limits an enum label to 63 bytes (NAMEDATALEN), so CREATE TYPE would fail while MySQL accepts it. Shorten the value by at least ${size - 63} byte(s).`,
				table: table.name,
				column: column.name,
			});
		}
		if (
			values.length === 0 ||
			values.length > 65_535 ||
			new Set(values).size !== values.length ||
			values.some(
				(value) =>
					Object(value) === value ||
					Object.prototype.toString.call(value) !== "[object String]" ||
					value.length === 0 ||
					value.trim() !== value ||
					!isPortableSqlText(value),
			)
		) {
			issues.push({
				level: "error",
				code: "invalid_enum_values",
				message: `Column "${column.name}" must declare between 1 and 65,535 unique non-empty enum values.`,
				table: table.name,
				column: column.name,
			});
		}
		const length = column.length;
		if (
			length !== undefined &&
			values.some((value) => !fitsCharacterLimit(value, length))
		) {
			issues.push({
				level: "error",
				code: "enum_value_exceeds_column_length",
				message: `Column "${column.name}" has enum values longer than its configured length.`,
				table: table.name,
				column: column.name,
			});
		}
	}
	if (
		column.autoIncrement &&
		!["id", "integer", "bigint"].includes(column.type)
	) {
		issues.push({
			level: "error",
			code: "invalid_auto_increment_type",
			message: `Column "${column.name}" cannot use autoIncrement() with ${column.type}.`,
			table: table.name,
			column: column.name,
		});
	}
	if (column.primaryKey && column.nullable) {
		issues.push({
			level: "error",
			code: "nullable_primary_key",
			message: `Column "${column.name}" is declared both primaryKey and nullable. A primary-key column is never nullable on either target — drop .nullable().`,
			table: table.name,
			column: column.name,
		});
	}
	if (
		column.default?.kind === "now" &&
		column.type !== "timestamp" &&
		column.type !== "timestamptz"
	) {
		issues.push({
			level: "error",
			code: "invalid_default_now_column",
			message: `Column "${column.name}" can use defaultNow() only with timestamp() or timestamptz().`,
			table: table.name,
			column: column.name,
		});
	}
	if (
		column.default?.kind !== undefined &&
		column.default.kind !== "literal" &&
		column.default.kind !== "json" &&
		column.default.kind !== "now"
	) {
		issues.push({
			level: "error",
			code: "invalid_default_column",
			message: `Column "${column.name}" uses an unsupported default value.`,
			table: table.name,
			column: column.name,
		});
	}
	if (
		column.default?.kind === "literal" &&
		!literalMatchesColumnDomain(column, column.default.value, "default")
	) {
		issues.push({
			level: "error",
			code: "invalid_default_value",
			message: `Column "${column.name}" has a default value that does not match ${column.type}.`,
			table: table.name,
			column: column.name,
		});
	}
	if (
		column.default?.kind === "json" &&
		column.type !== "json" &&
		!column.array
	) {
		issues.push({
			level: "error",
			code: "invalid_json_default_column",
			message: `Column "${column.name}" can use a JSON default only with json columns or array columns.`,
			table: table.name,
			column: column.name,
		});
	}
	if (
		column.default?.kind === "json" &&
		!isPortableJsonValue(column.default.value)
	) {
		issues.push({
			level: "error",
			code: "invalid_json_default_value",
			message: `Column "${column.name}" has a JSON default that cannot be represented without loss. Use only finite numbers, strings, booleans, null, dense arrays, and plain objects without cycles.`,
			table: table.name,
			column: column.name,
		});
	}
};

export const compatibleForeignKeyColumns = (
	source: ColumnIR,
	target: ColumnIR,
): boolean => {
	if (source.array || target.array) return false;
	if (source.type === target.type) {
		if (source.type === "string") return source.length === target.length;
		if (source.type === "enum")
			return (
				source.enumName === target.enumName &&
				source.length === target.length &&
				stable(source.enumValues) === stable(target.enumValues)
			);
		if (source.type === "decimal")
			return (
				source.precision === target.precision && source.scale === target.scale
			);
		return true;
	}
	if (target.type === "id") return source.type === "bigint";
	if (source.type === "id") return target.type === "bigint";
	return false;
};

const findColumnByName = (table: TableIR, name: string): ColumnIR | undefined =>
	Object.values(table.columns).find((candidate) => candidate.name === name);

type ExpressionFamily =
	| "array"
	| "boolean"
	| "character"
	| "document"
	| "decimal"
	| "enum"
	| "invalid"
	| "null"
	| "numeric"
	| "string_literal"
	| "temporal"
	| "unknown"
	| "uuid";

const expressionFamilyForColumn = (column: ColumnIR): ExpressionFamily => {
	if (column.array) return "array";
	if (column.type === "json") return "document";
	if (column.type === "decimal") return "decimal";
	if (
		column.type === "id" ||
		column.type === "integer" ||
		column.type === "bigint"
	) {
		return "numeric";
	}
	if (column.type === "boolean") return "boolean";
	if (column.type === "string" || column.type === "text") return "character";
	if (column.type === "uuid") return "uuid";
	if (column.type === "enum") return "enum";
	return "temporal";
};

const expressionFamilyForValue = (value: ExpressionValue): ExpressionFamily => {
	if (value === null) return "null";
	if (isNumberValue(value) || isBigIntValue(value)) return "numeric";
	if (isBooleanValue(value)) return "boolean";
	if (isStringValue(value)) return "string_literal";
	return "invalid";
};

const isPortableScalarFamily = (family: ExpressionFamily): boolean =>
	family === "boolean" ||
	family === "character" ||
	family === "decimal" ||
	family === "enum" ||
	family === "numeric" ||
	family === "string_literal" ||
	family === "temporal" ||
	family === "uuid";

const isOrderedScalarFamily = (family: ExpressionFamily): boolean =>
	family === "character" ||
	family === "decimal" ||
	family === "enum" ||
	family === "numeric" ||
	family === "string_literal" ||
	family === "temporal" ||
	family === "uuid";

const expressionFamiliesCompatible = (
	left: ExpressionFamily,
	right: ExpressionFamily,
): boolean => {
	if (left === "unknown" || right === "unknown") return true;
	if (left === "invalid" || right === "invalid") return false;
	if (left === "null" || right === "null") return true;
	if (!isPortableScalarFamily(left) || !isPortableScalarFamily(right)) {
		return false;
	}
	if (left === right) return true;
	if (
		(left === "numeric" || left === "decimal") &&
		(right === "numeric" || right === "decimal")
	) {
		return true;
	}
	if (left === "string_literal") {
		return (
			right === "decimal" ||
			right === "character" ||
			right === "enum" ||
			right === "temporal" ||
			right === "uuid"
		);
	}
	if (right === "string_literal") {
		return (
			left === "character" ||
			left === "decimal" ||
			left === "enum" ||
			left === "temporal" ||
			left === "uuid"
		);
	}
	return false;
};

const guardHelperName = (guard: MutationGuardIR): string => {
	if (guard.predicate.kind === "old_column_in") return "freezeWhen()";
	return guard.operations.includes("update") ? "immutable()" : "undeletable()";
};

const validateMutationGuards = (
	tables: TableIR[],
	issues: SchemaIssue[],
): void => {
	for (const table of tables) {
		const guard = table.mutationGuard;
		if (!guard) continue;
		const helper = guardHelperName(guard);

		if (guard.operations.length === 0) {
			issues.push({
				level: "error",
				code: "empty_guard_operations",
				message: `Table "${table.name}" declares ${helper} with no guarded operations. The emitted trigger would not have an event.`,
				table: table.name,
				constraint: guard.name,
			});
		}

		if (guard.predicate.kind === "old_column_in") {
			if (guard.operations.includes("insert")) {
				issues.push({
					level: "error",
					code: "invalid_guard_operation",
					message: `Table "${table.name}" cannot inspect the previous row on insert.`,
					table: table.name,
					constraint: guard.name,
				});
			}
			const guardColumn = findColumnByName(table, guard.predicate.column);
			if (!guardColumn) {
				issues.push({
					level: "error",
					code: "invalid_guard_column",
					message: `Table "${table.name}" declares ${helper} on column "${guard.predicate.column}", which the table does not have.`,
					table: table.name,
					column: guard.predicate.column,
				});
			}
			if (guard.predicate.values.length === 0) {
				issues.push({
					level: "error",
					code: "empty_freeze_values",
					message: `Table "${table.name}" declares ${helper} with no values. An empty freeze list can never match a row.`,
					table: table.name,
					column: guard.predicate.column,
					constraint: guard.name,
				});
			}
			for (const value of guard.predicate.values) {
				const family = expressionFamilyForValue(value);
				if (family === "invalid" || isNonFiniteNumber(value)) {
					issues.push({
						level: "error",
						code: "invalid_expression_value",
						message: `Table "${table.name}" declares ${helper} with a value that cannot be rendered as a finite SQL scalar.`,
						table: table.name,
						column: guard.predicate.column,
						constraint: guard.name,
					});
				} else if (
					guardColumn &&
					!expressionFamiliesCompatible(
						expressionFamilyForColumn(guardColumn),
						family,
					)
				) {
					issues.push({
						level: "error",
						code: "incompatible_expression_operands",
						message: `Table "${table.name}" declares ${helper} with a value incompatible with column "${guard.predicate.column}".`,
						table: table.name,
						column: guard.predicate.column,
						constraint: guard.name,
					});
				} else if (
					guardColumn &&
					!literalMatchesColumnDomain(guardColumn, value, "guard")
				) {
					issues.push({
						level: "error",
						code: "invalid_expression_domain_value",
						message: `Table "${table.name}" declares ${helper} with a value outside column "${guard.predicate.column}"'s declared domain.`,
						table: table.name,
						column: guard.predicate.column,
						constraint: guard.name,
					});
				}
			}
			for (const writable of guard.predicate.writable ?? []) {
				if (!findColumnByName(table, writable)) {
					issues.push({
						level: "error",
						code: "invalid_guard_column",
						message: `Table "${table.name}" declares ${helper} with writable column "${writable}", which the table does not have.`,
						table: table.name,
						column: writable,
						constraint: guard.name,
					});
				} else if (writable === guard.predicate.column) {
					issues.push({
						level: "error",
						code: "writable_freeze_column",
						message: `Table "${table.name}" declares ${helper} with its own column "${writable}" as writable. A frozen row could then leave the frozen state.`,
						table: table.name,
						column: writable,
						constraint: guard.name,
					});
				}
			}
		}
	}
};

const PORTABLE_EXACT_KEY_BYTES = 2_600;
/** Historical InnoDB exact-key refusal retained for version-pin stability. */
const MYSQL_MAX_KEY_BYTES = 3_072;

const MYSQL_KEY_DOC =
	"https://dev.mysql.com/doc/refman/9.7/en/innodb-limits.html";
const MYSQL_FK_TYPE_DOC =
	"https://dev.mysql.com/doc/refman/9.7/en/create-table-foreign-keys.html";
const MYSQL_IDENTIFIER_CASE_DOC =
	"https://dev.mysql.com/doc/refman/9.7/en/identifier-case-sensitivity.html";

/** `id` is `bigserial`/`bigint`; everything else is its own type. */
const integerWidth = (column: ColumnIR): string =>
	column.type === "id" ? "bigint" : column.type;

const validateAutoIncrementKeys = (
	tables: TableIR[],
	issues: SchemaIssue[],
): void => {
	for (const table of tables) {
		const leadsAKey = new Set<string>();
		for (const column of Object.values(table.columns)) {
			if (column.unique) leadsAKey.add(column.name);
		}
		const firstPrimaryKey = Object.values(table.columns).find(
			(column) => column.primaryKey,
		);
		if (firstPrimaryKey) leadsAKey.add(firstPrimaryKey.name);
		for (const collection of [table.uniques, table.indexes]) {
			for (const entry of collection) {
				const first = entry.columns[0];
				if (first) leadsAKey.add(first.name);
			}
		}
		const autoIncrement = Object.values(table.columns).filter(
			(column) => column.autoIncrement,
		);
		if (autoIncrement.length > 1) {
			issues.push({
				level: "error",
				code: "invalid_auto_increment_column",
				message: `Table "${table.name}" declares ${autoIncrement.length} autoIncrement columns (${autoIncrement.map((c) => c.name).join(", ")}). MySQL permits only one per table. See https://dev.mysql.com/doc/refman/8.4/en/create-table.html`,
				table: table.name,
			});
		}
		for (const column of autoIncrement) {
			if (leadsAKey.has(column.name)) continue;
			issues.push({
				level: "error",
				code: "invalid_auto_increment_column",
				message:
					`Column "${table.name}.${column.name}" uses autoIncrement() but leads no key. ` +
					`MySQL requires the AUTO_INCREMENT column to be the first or only column of some index ` +
					`and rejects the CREATE TABLE (error 1075). Give it .primaryKey() as the FIRST ` +
					`primary-key column, .unique(), or make it the first column of an index — or use ` +
					`column.id(), which is a key by construction. ` +
					`See https://dev.mysql.com/doc/refman/8.4/en/innodb-auto-increment-handling.html`,
				table: table.name,
				column: column.name,
			});
		}
	}
};

const validateExpressionFamilies = (
	tables: TableIR[],
	issues: SchemaIssue[],
): void => {
	for (const table of tables) {
		const expressions = tableExpressionRoots(table);

		for (const entry of expressions) {
			const report = (code: string, message: string): void => {
				issues.push({
					level: "error",
					code,
					message: `"${table.name}.${entry.object}" ${message}`,
					table: table.name,
					constraint: entry.object,
				});
			};
			const validateDomainValue = (
				expression: ExpressionIR,
				value: ExpressionValue,
			): void => {
				if (
					expression.kind !== "column" ||
					expressionFamilyForValue(value) === "invalid"
				) {
					return;
				}
				const column = findColumnByName(table, expression.name);
				if (column && !literalMatchesColumnDomain(column, value)) {
					report(
						"invalid_expression_domain_value",
						`uses a literal outside column "${column.name}"'s declared domain.`,
					);
				}
			};

			const infer = (expression: ExpressionIR): ExpressionFamily => {
				if (isRawExpression(expression)) {
					report(
						"unsupported_raw_expression",
						"contains raw SQL. Portable authoring accepts only structured expression nodes.",
					);
					return "unknown";
				}
				if (expression.kind === "column") {
					if (expression.table && expression.table !== table.name) {
						report(
							"cross_table_expression_reference",
							`references "${expression.table}.${expression.name}" from table "${table.name}". Checks, indexes, and unique predicates may reference only their own table.`,
						);
					}
					const column = findColumnByName(table, expression.name);
					if (!column) {
						report(
							"unknown_expression_column",
							`references unknown column "${expression.name}".`,
						);
					}
					return column ? expressionFamilyForColumn(column) : "unknown";
				}
				if (expression.kind === "value") {
					const family = expressionFamilyForValue(expression.value);
					if (
						family === "invalid" ||
						isNonFiniteNumber(expression.value) ||
						(isStringValue(expression.value) &&
							!isPortableSqlText(expression.value))
					) {
						report(
							"invalid_expression_value",
							"contains a value that cannot be rendered as a finite SQL scalar.",
						);
					}
					return family;
				}
				if (expression.kind === "logical") {
					const families = expression.expressions.map(infer);
					if (
						families.some(
							(family) =>
								family !== "boolean" &&
								family !== "null" &&
								family !== "unknown",
						)
					) {
						report(
							"incompatible_expression_operands",
							`uses ${expression.operator} with a non-boolean operand.`,
						);
					}
					return "boolean";
				}
				if (expression.kind === "not") {
					const family = infer(expression.expression);
					if (
						family !== "boolean" &&
						family !== "null" &&
						family !== "unknown"
					) {
						report(
							"incompatible_expression_operands",
							"uses not with a non-boolean operand.",
						);
					}
					return "boolean";
				}
				if (
					expression.kind === "is_null" ||
					expression.kind === "is_not_null"
				) {
					infer(expression.expression);
					return "boolean";
				}
				if (expression.kind === "in" || expression.kind === "not_in") {
					const family = infer(expression.expression);
					if (expression.values.length === 0) {
						report(
							"empty_membership_values",
							`uses ${expression.kind === "in" ? "in" : "not_in"} with no values.`,
						);
					}
					if (
						family !== "unknown" &&
						family !== "null" &&
						!isPortableScalarFamily(family)
					) {
						report(
							"incompatible_expression_operands",
							`uses ${expression.kind} with a non-scalar operand.`,
						);
					}
					for (const value of expression.values) {
						const valueFamily = expressionFamilyForValue(value);
						if (valueFamily === "invalid" || isNonFiniteNumber(value)) {
							report(
								"invalid_expression_value",
								"contains a membership value that cannot be rendered as a finite SQL scalar.",
							);
						} else if (!expressionFamiliesCompatible(family, valueFamily)) {
							report(
								"incompatible_expression_operands",
								`uses ${expression.kind} with a value incompatible with its operand.`,
							);
						} else {
							validateDomainValue(expression.expression, value);
						}
					}
					return "boolean";
				}
				if (expression.kind === "like" || expression.kind === "matches") {
					const family = infer(expression.expression);
					if (!isPortableSqlText(expression.pattern)) {
						report(
							"invalid_expression_value",
							"contains a pattern with NUL or malformed Unicode text.",
						);
					} else if (
						expression.kind === "matches" &&
						!isPortableRegexPattern(expression.pattern)
					) {
						report(
							"unportable_regex_pattern",
							`uses the regular expression ${JSON.stringify(expression.pattern)}, outside the portable subset: a literal substring with an optional start anchor, or a fully anchored run of ASCII letter/digit classes with fixed repeats such as "^[A-Z]{3}$". PostgreSQL and MySQL use different regex engines; rewrite the pattern in that subset or enforce it in application code.`,
						);
					}
					if (
						family !== "character" &&
						family !== "string_literal" &&
						family !== "null" &&
						family !== "unknown"
					) {
						report(
							"incompatible_expression_operands",
							`uses ${expression.kind} with a non-character operand.`,
						);
					}
					return "boolean";
				}

				const operator: string = expression.operator;
				const left = infer(expression.left);
				const right = infer(expression.right);
				if (
					operator === "+" ||
					operator === "-" ||
					operator === "*" ||
					operator === "/"
				) {
					report(
						"unportable_arithmetic_expression",
						`uses arithmetic operator ${operator}. PostgreSQL and MySQL differ in overflow, division, and result-type semantics; compute the derived value in application code.`,
					);
					if (
						![left, right].every(
							(family) =>
								family === "numeric" ||
								family === "decimal" ||
								family === "null" ||
								family === "unknown",
						)
					) {
						report(
							"incompatible_expression_operands",
							`uses arithmetic operator ${operator} with a non-numeric operand.`,
						);
					}
					return "numeric";
				}
				if (
					expression.left.kind === "column" &&
					expression.right.kind === "value"
				) {
					validateDomainValue(expression.left, expression.right.value);
				} else if (
					expression.right.kind === "column" &&
					expression.left.kind === "value"
				) {
					validateDomainValue(expression.right, expression.left.value);
				}
				if (
					expression.operator !== "=" &&
					expression.operator !== "!=" &&
					(left === "character" || right === "character")
				) {
					report(
						"unportable_character_ordering",
						`orders character data with ${expression.operator}. The supported PostgreSQL and MySQL collations preserve exact equality but do not promise the same Unicode sort order; use equality, membership, or application-owned ordering.`,
					);
				}
				if (expression.operator === "=" || expression.operator === "!=") {
					if (!expressionFamiliesCompatible(left, right)) {
						report(
							"incompatible_expression_operands",
							`compares incompatible operands with ${expression.operator}.`,
						);
					}
					return "boolean";
				}
				if (
					![left, right].every(
						(family) =>
							family === "null" ||
							family === "unknown" ||
							isOrderedScalarFamily(family),
					) ||
					!expressionFamiliesCompatible(left, right)
				) {
					report(
						"incompatible_expression_operands",
						`uses ordering operator ${expression.operator} with incompatible operands.`,
					);
				}
				return "boolean";
			};

			const family = infer(entry.expression);
			if (
				entry.predicate &&
				family !== "boolean" &&
				family !== "null" &&
				family !== "unknown"
			) {
				report(
					"incompatible_expression_operands",
					"must be a boolean predicate.",
				);
			}
		}
	}
};

const validatePortableConstructs = (
	tables: TableIR[],
	issues: SchemaIssue[],
): void => {
	const byName = new Map(tables.map((table) => [table.name, table]));

	const foldedTables = new Map<string, string>();
	for (const table of tables) {
		const folded = table.name.toLowerCase();
		const previous = foldedTables.get(folded);
		if (previous && previous !== table.name) {
			issues.push({
				level: "error",
				code: "identifier_case_collision",
				message:
					`Tables "${previous}" and "${table.name}" differ only in case. PostgreSQL quotes ` +
					`identifiers and keeps them distinct; on MySQL whether they collide depends on the ` +
					`server's \`lower_case_table_names\`, which is 0 on Linux and 1 or 2 on macOS and ` +
					`Windows — so the same schema is valid on one machine and fatal on another. Rename ` +
					`one of them to differ by more than case. See ${MYSQL_IDENTIFIER_CASE_DOC}`,
				table: table.name,
			});
		}
		if (!previous) foldedTables.set(folded, table.name);

		const foldedColumns = new Map<string, string>();
		for (const column of Object.values(table.columns)) {
			const key = column.name.toLowerCase();
			const seen = foldedColumns.get(key);
			if (seen && seen !== column.name) {
				issues.push({
					level: "error",
					code: "identifier_case_collision",
					message:
						`Columns "${seen}" and "${column.name}" on "${table.name}" differ only in case. ` +
						`MySQL column names are ALWAYS case-insensitive, so it rejects the table with ` +
						`ER_DUP_FIELDNAME while PostgreSQL creates both. Rename one of them. ` +
						`See ${MYSQL_IDENTIFIER_CASE_DOC}`,
					table: table.name,
					column: column.name,
				});
			}
			if (!seen) foldedColumns.set(key, column.name);
		}

		for (const column of Object.values(table.columns)) {
			if (!column.unique) continue;
			const keyBytes = mysqlKeyBytes(column);
			if (keyBytes !== null && keyBytes <= MYSQL_MAX_KEY_BYTES) continue;
			issues.push({
				level: "error",
				code: "unportable_inline_unique",
				message:
					`Column "${table.name}.${column.name}" declares an inline .unique(), which needs ` +
					`${keyBytes === null ? "an unbounded" : `${keyBytes} bytes of`} MySQL index key. ` +
					`Narrow the value or use a surrogate key. Hash-backed uniqueness is not substituted because collisions would weaken the constraint. ` +
					`See ${MYSQL_KEY_DOC}`,
				table: table.name,
				column: column.name,
			});
		}
		for (const entry of [...table.indexes, ...table.uniques]) {
			if ((entry.expressions?.length ?? 0) === 0) continue;
			issues.push({
				level: "error",
				code: "unsupported_key_expression",
				message: `"${table.name}.${entry.name}" declares an expression key. PostgreSQL and MySQL accept different expression syntax and function semantics; use physical columns only.`,
				table: table.name,
				constraint: entry.name,
			});
		}

		const primaryMembers = Object.values(table.columns).filter(
			(column) => column.primaryKey,
		);
		const btreeEntries: {
			name: string;
			members: ColumnIR[];
			overhead: number;
			column?: string;
		}[] = [];
		if (primaryMembers.length > 0) {
			btreeEntries.push({
				name: "primary key",
				members: primaryMembers,
				overhead: 0,
			});
		}
		for (const column of Object.values(table.columns)) {
			if (column.unique || column.indexed) {
				btreeEntries.push({
					name: column.unique ? "inline unique" : "inline index",
					members: [column],
					overhead: 0,
					column: column.name,
				});
			}
		}
		for (const entry of [...table.indexes, ...table.uniques]) {
			const members = entry.columns
				.map((reference) => findColumnByName(table, reference.name))
				.filter((column): column is ColumnIR => column !== undefined);
			if (members.length !== entry.columns.length) continue;
			btreeEntries.push({
				name: entry.name,
				members,
				overhead: "where" in entry && entry.where ? 1 : 0,
			});
		}
		for (const entry of btreeEntries) {
			const widths = entry.members.map(mysqlKeyBytes);
			const total = widths.reduce<number>(
				(sum, width) => sum + (width ?? PORTABLE_EXACT_KEY_BYTES + 1),
				entry.overhead,
			);
			if (
				widths.every((width) => width !== null) &&
				total <= PORTABLE_EXACT_KEY_BYTES
			) {
				continue;
			}
			issues.push({
				level: "error",
				code: "unportable_btree_index_width",
				message: `B-tree entry "${table.name}.${entry.name}" can exceed the shared ${PORTABLE_EXACT_KEY_BYTES}-byte ceiling. Narrow the key or manage a target-specific access path outside the shared schema.`,
				table: table.name,
				...(entry.column
					? { column: entry.column }
					: { constraint: entry.name }),
			});
		}

		for (const unique of table.uniques) {
			const members = unique.columns
				.map((reference) => findColumnByName(table, reference.name))
				.filter((column): column is ColumnIR => column !== undefined);
			if (members.length !== unique.columns.length) continue;
			const widths = members.map(mysqlKeyBytes);
			const total = widths.reduce<number>(
				(sum, width) => sum + (width ?? MYSQL_MAX_KEY_BYTES + 1),
				unique.where ? 1 : 0,
			);
			if (
				widths.every((width) => width !== null) &&
				total <= MYSQL_MAX_KEY_BYTES
			) {
				continue;
			}
			issues.push({
				level: "error",
				code: "unportable_unique_key",
				message: `Unique constraint "${table.name}.${unique.name}" cannot use the complete key within InnoDB's ${MYSQL_MAX_KEY_BYTES}-byte ceiling. Narrow or remove the unbounded key member. Prefix and hash substitutions do not preserve exact equality.`,
				table: table.name,
				constraint: unique.name,
			});
		}

		const authoredCheckColumns = new Set(
			table.checks.flatMap((check) => [...expressionColumns(check.expression)]),
		);
		// The MySQL partial-unique emulation reads predicate columns, which InnoDB bars native actions on; reuse the generator's read set.
		const emulationReads = new Set<string>();
		for (const partial of table.uniques) {
			if (!partial.where) continue;
			const keyColumns = new Set(partial.columns.map((column) => column.name));
			const simplified = simplifyMysqlPredicate(partial.where, keyColumns);
			if (!simplified) continue;
			for (const name of expressionColumns(simplified)) {
				emulationReads.add(name);
			}
		}
		for (const foreignKey of table.foreignKeys) {
			const selfReferential = foreignKey.references.table === table.name;
			const writesRows =
				foreignKey.onDelete === "cascade" ||
				foreignKey.onDelete === "set_null" ||
				foreignKey.onUpdate === "cascade" ||
				foreignKey.onUpdate === "set_null";
			if (!selfReferential || !writesRows) continue;
			if (table.mutationGuard) {
				issues.push({
					level: "error",
					code: "unportable_self_referential_guard_action",
					message: `Foreign key "${table.name}.${foreignKey.name}" uses a writing action on its guarded table. MySQL must use the native self-referential action because a trigger cannot modify its own subject table, but native actions do not activate row triggers. Remove the action, the mutation guard, or the self-reference.`,
					table: table.name,
					constraint: foreignKey.name,
				});
			}

			const actionColumns = [
				...foreignKey.columns.map((column) => column.name),
				...foreignKey.references.columns,
			];
			const checkConflict = actionColumns.some((name) => {
				if (authoredCheckColumns.has(name)) return true;
				if (emulationReads.has(name)) return true;
				const column = findColumnByName(table, name);
				return column ? mysqlColumnHasDomainCheck(column) : false;
			});
			if (checkConflict) {
				issues.push({
					level: "error",
					code: "unportable_self_referential_check_action",
					message: `Foreign key "${table.name}.${foreignKey.name}" uses a writing self-reference on a column that a CHECK constraint or a MySQL partial-unique predicate column reads. MySQL prohibits referential actions on columns read by generated columns, and a self-trigger cannot emulate the action. Remove the action, the constraint, or the self-reference.`,
					table: table.name,
					constraint: foreignKey.name,
				});
			}
		}
	}

	// MySQL requires identical integer width across a foreign key.
	for (const table of tables) {
		for (const foreignKey of table.foreignKeys) {
			const target = byName.get(foreignKey.references.table);
			if (!target) continue;
			const pairs = Math.min(
				foreignKey.columns.length,
				foreignKey.references.columns.length,
			);
			for (let index = 0; index < pairs; index += 1) {
				const localRef = foreignKey.columns[index];
				const targetName = foreignKey.references.columns[index];
				if (!localRef || !targetName) continue;
				const local = findColumnByName(table, localRef.name);
				const remote = findColumnByName(target, targetName);
				if (!local || !remote) continue;
				const localWidth = integerWidth(local);
				const remoteWidth = integerWidth(remote);
				if (localWidth === remoteWidth) continue;
				if (!["integer", "bigint"].includes(localWidth)) continue;
				if (!["integer", "bigint"].includes(remoteWidth)) continue;
				issues.push({
					level: "error",
					code: "unportable_foreign_key_width",
					message:
						`Foreign key "${foreignKey.name}" maps ${localWidth} "${table.name}.${local.name}" to ` +
						`${remoteWidth} "${target.name}.${remote.name}". PostgreSQL accepts a foreign key ` +
						`between different integer widths; MySQL requires that "the size and sign of fixed ` +
						`precision types such as INTEGER and DECIMAL must be the same" and rejects the ` +
						`ALTER TABLE with ER_FK_INCOMPATIBLE_COLUMNS. Because foreign keys are emitted after ` +
						`every table, MySQL would end up with all the tables and none of the referential ` +
						`integrity. Declare "${local.name}" as ${remoteWidth === "bigint" ? "column.bigint()" : "column.integer()"} ` +
						`to match "${target.name}.${remote.name}"${remoteWidth === "bigint" && remote.type === "id" ? " (column.id() is bigint-shaped)" : ""}. ` +
						`See ${MYSQL_FK_TYPE_DOC}`,
					table: table.name,
					column: local.name,
				});
			}
		}
	}
};

const MYSQL_MAX_COLUMNS = 1_017;
const MYSQL_MAX_INDEX_COLUMNS = 16;
const MYSQL_MAX_SECONDARY_INDEXES = 64;
const MYSQL_SAFE_MAX_ROW_BYTES = 65_000;

const validateMysqlTableLimits = (
	tables: TableIR[],
	issues: SchemaIssue[],
): void => {
	for (const table of tables) {
		const columns = Object.values(table.columns);
		const generatedColumns = table.uniques.filter(
			(unique) => unique.where !== undefined,
		).length;
		if (columns.length + generatedColumns > MYSQL_MAX_COLUMNS) {
			issues.push({
				level: "error",
				code: "unportable_mysql_table_limit",
				message: `Table "${table.name}" needs ${columns.length + generatedColumns} MySQL columns after portable lowering. InnoDB permits at most ${MYSQL_MAX_COLUMNS}. Split the table or remove generated partial-unique columns.`,
				table: table.name,
			});
		}

		const keySizes = [
			columns.filter((column) => column.primaryKey).length,
			...table.indexes.map(
				(index) => index.columns.length + (index.expressions?.length ?? 0),
			),
			...table.uniques.map(
				(unique) =>
					unique.columns.length +
					(unique.expressions?.length ?? 0) +
					(unique.where ? 1 : 0),
			),
			...table.foreignKeys.flatMap((foreignKey) => [
				foreignKey.columns.length,
				foreignKey.references.columns.length,
			]),
		];
		if (keySizes.some((size) => size > MYSQL_MAX_INDEX_COLUMNS)) {
			issues.push({
				level: "error",
				code: "unportable_mysql_table_limit",
				message: `Table "${table.name}" declares a key with more than ${MYSQL_MAX_INDEX_COLUMNS} columns. InnoDB rejects the key. Split the key or use a portable surrogate.`,
				table: table.name,
			});
		}

		const availableKeys: string[][] = [];
		const primary = columns
			.filter((column) => column.primaryKey)
			.map((column) => column.name);
		if (primary.length > 0) availableKeys.push(primary);
		for (const column of columns) {
			if (column.unique || column.indexed) availableKeys.push([column.name]);
		}
		for (const index of table.indexes) {
			availableKeys.push(index.columns.map((column) => column.name));
		}
		for (const unique of table.uniques) {
			availableKeys.push(unique.columns.map((column) => column.name));
		}
		let secondaryIndexes =
			columns.filter((column) => column.unique || column.indexed).length +
			table.indexes.length +
			table.uniques.length;
		for (const foreignKey of table.foreignKeys) {
			const names = foreignKey.columns.map((column) => column.name);
			const covered = availableKeys.some(
				(key) =>
					key.length >= names.length &&
					names.every((name, position) => key[position] === name),
			);
			if (covered) continue;
			secondaryIndexes += 1;
			availableKeys.push(names);
		}
		if (secondaryIndexes > MYSQL_MAX_SECONDARY_INDEXES) {
			issues.push({
				level: "error",
				code: "unportable_mysql_table_limit",
				message: `Table "${table.name}" can require ${secondaryIndexes} MySQL secondary indexes. InnoDB permits at most ${MYSQL_MAX_SECONDARY_INDEXES}. Remove or combine indexes.`,
				table: table.name,
			});
		}

		let rowBytes = Math.ceil(columns.length / 8) + generatedColumns;
		for (const column of columns) {
			if (column.type === "string") {
				rowBytes += (column.length ?? 191) * 4 + 2;
				continue;
			}
			if (column.type === "uuid") {
				rowBytes += 37;
				continue;
			}
			if (column.type === "text" || column.type === "json") {
				// Conservative DYNAMIC-row off-page pointer and local metadata.
				rowBytes += 20;
				continue;
			}
			rowBytes += mysqlKeyBytes(column) ?? 20;
		}
		if (rowBytes > MYSQL_SAFE_MAX_ROW_BYTES) {
			issues.push({
				level: "error",
				code: "unportable_mysql_table_limit",
				message: `Table "${table.name}" has a declared MySQL row budget of ${rowBytes} bytes, above the portable ${MYSQL_SAFE_MAX_ROW_BYTES}-byte ceiling. Narrow bounded strings or move large values to text or JSON columns.`,
				table: table.name,
			});
		}
	}
};

const validateMutationGuardKeys = (
	tables: TableIR[],
	issues: SchemaIssue[],
): void => {
	for (const table of tables) {
		const guard = table.mutationGuard;
		if (!guard?.operations.includes("delete")) continue;
		const hasCandidate =
			Object.values(table.columns).some(
				(column) => column.primaryKey || column.unique,
			) ||
			table.uniques.some(
				(unique) =>
					unique.columns.length > 0 &&
					!unique.where &&
					!(unique.expressions?.length ?? 0),
			);
		if (hasCandidate) continue;
		issues.push({
			level: "error",
			code: "mutation_guard_requires_key",
			message: `Mutation guard "${table.name}.${guard.name}" blocks DELETE and therefore requires a primary or unconditional unique key. The MySQL truncate guard references that key so TRUNCATE cannot bypass row triggers.`,
			table: table.name,
			constraint: guard.name,
		});
	}
};

export const validateTables = (
	tables: TableIR[],
	issues: SchemaIssue[],
): void => {
	if (!validateExpressionGraphs(tables, issues)) return;
	const tableNames = new Set<string>();
	const globalNames = new Map<string, string>();
	const tableByName = new Map<string, TableIR>();
	const columnLookups = new Map<
		TableIR,
		{ byName: Map<string, ColumnIR>; values: ColumnIR[] }
	>();
	for (const table of tables) {
		if (!tableByName.has(table.name)) tableByName.set(table.name, table);
	}

	for (const table of tables) {
		validateIdentifier(
			issues,
			table.name,
			"invalid_table_name",
			`Invalid table name "${table.name}".`,
			{
				table: table.name,
			},
		);
		validateReservedPrefix(issues, table.name, { table: table.name });
		if (tableNames.has(table.name)) {
			issues.push({
				level: "error",
				code: "duplicate_table",
				message: `Duplicate table "${table.name}".`,
				table: table.name,
			});
		}
		tableNames.add(table.name);

		const physicalColumns = new Map<string, string>();
		const columnValues = Object.values(table.columns);
		for (const [propertyName, column] of Object.entries(table.columns)) {
			validateColumnDefinition(issues, table, propertyName, column);
			const existing = physicalColumns.get(column.name);
			if (existing) {
				issues.push({
					level: "error",
					code: "duplicate_column",
					message: `Columns "${existing}" and "${propertyName}" both map to "${column.name}".`,
					table: table.name,
					column: column.name,
				});
			}
			physicalColumns.set(column.name, propertyName);
		}
		columnLookups.set(table, {
			byName: new Map(
				columnValues.map((column) => [column.name, column] as const),
			),
			values: columnValues,
		});

		const seenLocalNames = new Set<string>();
		const seenIndexDefinitions = new Map<string, string>();
		const seenUniqueDefinitions = new Map<string, string>();
		const seenCheckDefinitions = new Map<string, string>();
		for (const extra of [
			...table.indexes,
			...table.uniques,
			...table.foreignKeys,
			...table.checks,
		]) {
			validateIdentifier(
				issues,
				extra.name,
				"invalid_constraint_name",
				`Invalid schema object name "${extra.name}".`,
				{
					table: table.name,
				},
			);
			validateReservedPrefix(issues, extra.name, { table: table.name });
			const storedName = truncateIdentifier(extra.name);
			const previousTable = globalNames.get(storedName);
			if (previousTable) {
				issues.push({
					level: "error",
					code: "duplicate_schema_object_name",
					message:
						storedName === extra.name
							? `Schema object name "${extra.name}" is already used on table "${previousTable}".`
							: `Schema object name "${extra.name}" collides with a name on table "${previousTable}" once truncated to "${storedName}".`,
					table: table.name,
				});
			}
			globalNames.set(storedName, table.name);
			if (seenLocalNames.has(extra.name)) {
				issues.push({
					level: "error",
					code: "duplicate_table_object_name",
					message: `Table "${table.name}" defines "${extra.name}" more than once.`,
					table: table.name,
				});
			}
			seenLocalNames.add(extra.name);
		}

		for (const index of table.indexes) {
			if (index.where) {
				issues.push({
					level: "error",
					code: "unportable_partial_index",
					message: `Index "${table.name}.${index.name}" has a WHERE predicate. PostgreSQL supports partial indexes, but MySQL does not. Remove the predicate or maintain a target-specific access path outside the shared schema.`,
					table: table.name,
					constraint: index.name,
				});
			}
			const definition = stable({
				columns: index.columns.map((column) => column.name),
				expressions: index.expressions,
				where: index.where,
			});
			const duplicate = seenIndexDefinitions.get(definition);
			if (duplicate) {
				issues.push({
					level: "error",
					code: "duplicate_index",
					message: `Index "${index.name}" duplicates index "${duplicate}" on the same columns.`,
					table: table.name,
				});
			}
			seenIndexDefinitions.set(definition, index.name);
			for (const column of index.columns) {
				if (!physicalColumns.has(column.name)) {
					issues.push({
						level: "error",
						code: "invalid_index_column",
						message: `Index "${index.name}" references unknown column "${column.name}".`,
						table: table.name,
						column: column.name,
					});
				}
			}
			for (const column of [
				...(index.expressions ?? []).flatMap(expressionColumnsOf),
				...(index.where ? expressionColumnsOf(index.where) : []),
			]) {
				if (!physicalColumns.has(column)) {
					issues.push({
						level: "error",
						code: "invalid_index_column",
						message: `Index "${index.name}" references unknown column "${column}".`,
						table: table.name,
						column,
					});
				}
			}
		}

		for (const unique of table.uniques) {
			const definition = stable({
				columns: unique.columns.map((column) => column.name),
				expressions: unique.expressions,
				where: unique.where,
			});
			const duplicate = seenUniqueDefinitions.get(definition);
			if (duplicate) {
				issues.push({
					level: "error",
					code: "duplicate_unique_constraint",
					message: `Unique constraint "${unique.name}" duplicates unique constraint "${duplicate}" on the same columns.`,
					table: table.name,
				});
			}
			seenUniqueDefinitions.set(definition, unique.name);
			for (const column of unique.columns) {
				if (!physicalColumns.has(column.name)) {
					issues.push({
						level: "error",
						code: "invalid_unique_column",
						message: `Unique constraint "${unique.name}" references unknown column "${column.name}".`,
						table: table.name,
						column: column.name,
					});
				}
			}
			for (const column of [
				...(unique.expressions ?? []).flatMap(expressionColumnsOf),
				...(unique.where ? expressionColumnsOf(unique.where) : []),
			]) {
				if (!physicalColumns.has(column)) {
					issues.push({
						level: "error",
						code: "invalid_unique_column",
						message: `Unique constraint "${unique.name}" references unknown column "${column}".`,
						table: table.name,
						column,
					});
				}
			}
		}

		for (const check of table.checks) {
			const definition = stable(check.expression);
			const duplicate = seenCheckDefinitions.get(definition);
			if (duplicate) {
				issues.push({
					level: "error",
					code: "duplicate_check_constraint",
					message: `Check "${check.name}" duplicates check "${duplicate}" with the same expression.`,
					table: table.name,
				});
			}
			seenCheckDefinitions.set(definition, check.name);
			for (const column of expressionColumnsOf(check.expression)) {
				if (!physicalColumns.has(column)) {
					issues.push({
						level: "error",
						code: "invalid_check_column",
						message: `Check "${check.name}" references unknown column "${column}".`,
						table: table.name,
						column,
					});
				}
			}
		}
	}

	for (const table of tables) {
		const localColumns = columnLookups.get(table)?.byName;
		const seenForeignKeyDefinitions = new Map<string, string>();
		for (const foreignKey of table.foreignKeys) {
			const definition = stable({
				columns: foreignKey.columns.map((column) => column.name),
				references: foreignKey.references,
				onDelete: foreignKey.onDelete,
				onUpdate: foreignKey.onUpdate,
			});
			const duplicate = seenForeignKeyDefinitions.get(definition);
			if (duplicate) {
				issues.push({
					level: "error",
					code: "duplicate_foreign_key",
					message: `Foreign key "${foreignKey.name}" duplicates foreign key "${duplicate}" with the same relationship.`,
					table: table.name,
				});
			}
			seenForeignKeyDefinitions.set(definition, foreignKey.name);
			const target = tableByName.get(foreignKey.references.table);
			if (!target) {
				issues.push({
					level: "error",
					code: "invalid_foreign_key_table",
					message: `Foreign key "${foreignKey.name}" references unknown table "${foreignKey.references.table}".`,
					table: table.name,
				});
			}
			if (
				target &&
				foreignKey.columns.length !== foreignKey.references.columns.length
			) {
				issues.push({
					level: "error",
					code: "invalid_foreign_key_reference",
					message: `Foreign key "${foreignKey.name}" maps ${foreignKey.columns.length} local columns to ${foreignKey.references.columns.length} referenced columns.`,
					table: table.name,
				});
			}
			for (const column of foreignKey.columns) {
				const localColumn = localColumns?.get(column.name);
				if (!localColumn) {
					issues.push({
						level: "error",
						code: "invalid_foreign_key_column",
						message: `Foreign key "${foreignKey.name}" references unknown column "${column.name}".`,
						table: table.name,
						column: column.name,
					});
				}
				for (const [event, action] of [
					["Delete", foreignKey.onDelete],
					["Update", foreignKey.onUpdate],
				] as const) {
					if (action === "set_null" && localColumn && !localColumn.nullable) {
						issues.push({
							level: "error",
							code: "invalid_foreign_key_set_null",
							message: `Foreign key "${foreignKey.name}" cannot use on${event}("set_null") because "${column.name}" is not nullable.`,
							table: table.name,
							column: column.name,
						});
					}
				}
			}
			if (target) {
				const targetLookup = columnLookups.get(target);
				for (const column of foreignKey.references.columns) {
					if (!targetLookup?.byName.has(column)) {
						issues.push({
							level: "error",
							code: "invalid_foreign_key_reference_column",
							message: `Foreign key "${foreignKey.name}" references unknown column "${column}" on "${target.name}".`,
							table: table.name,
							column,
						});
					}
				}
				const referencedNames = foreignKey.references.columns;
				const targetColumns = targetLookup?.values ?? [];
				const allReferencesExist = referencedNames.every((name) =>
					targetLookup?.byName.has(name),
				);
				const primaryNames = targetColumns
					.filter((column) => column.primaryKey)
					.map((column) => column.name);
				const referencesPrimaryKey =
					primaryNames.length === referencedNames.length &&
					primaryNames.every((name, index) => name === referencedNames[index]);
				const referencesInlineUnique =
					referencedNames.length === 1 &&
					targetColumns.some(
						(column) => column.name === referencedNames[0] && column.unique,
					);
				const referencesTableUnique = target.uniques.some(
					(unique) =>
						unique.where === undefined &&
						(unique.expressions?.length ?? 0) === 0 &&
						unique.columns.length === referencedNames.length &&
						unique.columns.every(
							(column, index) => column.name === referencedNames[index],
						),
				);
				if (
					allReferencesExist &&
					!referencesPrimaryKey &&
					!referencesInlineUnique &&
					!referencesTableUnique
				) {
					issues.push({
						level: "error",
						code: "foreign_key_target_not_unique",
						message: `Foreign key "${foreignKey.name}" references "${target.name}(${referencedNames.join(", ")})", which is not a primary key or an unconditional unique key on both targets.`,
						table: table.name,
					});
				}
				for (
					let index = 0;
					index <
					Math.min(
						foreignKey.columns.length,
						foreignKey.references.columns.length,
					);
					index += 1
				) {
					const localRef = foreignKey.columns[index];
					const referencedColumnName = foreignKey.references.columns[index];
					if (!localRef || !referencedColumnName) continue;
					const source = findColumnByName(table, localRef.name);
					const targetColumn = findColumnByName(target, referencedColumnName);
					if (
						source &&
						targetColumn &&
						!compatibleForeignKeyColumns(source, targetColumn)
					) {
						issues.push({
							level: "error",
							code: "incompatible_foreign_key_column",
							message: `Foreign key "${foreignKey.name}" maps incompatible columns "${table.name}.${source.name}" and "${target.name}.${targetColumn.name}".`,
							table: table.name,
							column: source.name,
						});
					}
				}
			}
		}
	}
	validateMutationGuardKeys(tables, issues);

	validateMutationGuards(tables, issues);
	validateDerivedNames(tables, issues);
	validatePortableConstructs(tables, issues);
	validateMysqlTableLimits(tables, issues);
	validateAutoIncrementKeys(tables, issues);
	validateExpressionFamilies(tables, issues);
	validateExpressionArity(tables, issues);
	validateNotNullForeignKeyCycles(tables, issues);
	validateEnumTypeConsistency(tables, issues);
	validatePrimaryKeyPortability(tables, issues);
	validateEmptyKeys(tables, issues);
};

/** Enum columns sharing an `enumName` must declare the same values. */
const validateEnumTypeConsistency = (
	tables: TableIR[],
	issues: SchemaIssue[],
): void => {
	const tableNames = new Set(tables.map((table) => table.name));
	const byName = new Map<
		string,
		{ values: readonly string[]; table: string; column: string }
	>();
	for (const table of tables) {
		for (const column of Object.values(table.columns)) {
			if (column.type !== "enum" || column.array) continue;
			if (column.enumName !== undefined) {
				validateIdentifier(
					issues,
					column.enumName,
					"invalid_enum_name",
					`Invalid enum type name "${column.enumName}".`,
					{ table: table.name, column: column.name },
				);
				validateReservedPrefix(issues, column.enumName, {
					table: table.name,
					column: column.name,
				});
				if (column.enumName === "") {
					issues.push({
						level: "error",
						code: "invalid_enum_name",
						message: `Column "${column.name}" declares an empty enumName. Omit enumName to derive one, or name the type.`,
						table: table.name,
						column: column.name,
					});
				}
				if (column.enumName && tableNames.has(column.enumName)) {
					issues.push({
						level: "error",
						code: "enum_name_collides_with_table",
						message:
							`Enum type name "${column.enumName}" (column "${table.name}.${column.name}") is also a table name. ` +
							`PostgreSQL creates tables as composite types in the same namespace, so the generated ` +
							`create type would make every create table fail with "type already exists" and ` +
							`the whole artifact would apply zero tables. Rename the enum type.`,
						table: table.name,
						column: column.name,
					});
				}
			}
			if (!column.enumName || !column.enumValues?.length) continue;
			const existing = byName.get(column.enumName);
			if (!existing) {
				byName.set(column.enumName, {
					values: column.enumValues,
					table: table.name,
					column: column.name,
				});
				continue;
			}
			const same =
				existing.values.length === column.enumValues.length &&
				existing.values.every(
					(value, position) => value === column.enumValues?.[position],
				);
			if (!same) {
				issues.push({
					level: "error",
					code: "conflicting_enum_type",
					message:
						`Enum type "${column.enumName}" is declared by both "${existing.table}.${existing.column}" ` +
						`(${existing.values.join(", ")}) and "${table.name}.${column.name}" ` +
						`(${column.enumValues.join(", ")}) with different values. PostgreSQL creates the type ` +
						`once and constrains BOTH columns to the first list; MySQL enforces each column's own. ` +
						`Rename one, or give both the same values.`,
					table: table.name,
					column: column.name,
				});
			}
		}
	}
};

// The shared key-width ceiling is enforced separately by `unportable_btree_index_width`.
const validatePrimaryKeyPortability = (
	tables: TableIR[],
	issues: SchemaIssue[],
): void => {
	for (const table of tables) {
		const members = Object.values(table.columns).filter(
			(column) => column.primaryKey,
		);
		if (members.length === 0) continue;
		let total = 0;
		for (const column of members) {
			const bytes = mysqlKeyBytes(column);
			if (bytes === null) {
				issues.push({
					level: "error",
					code: "unportable_primary_key_width",
					message:
						`Column "${table.name}.${column.name}" is a primary-key member with an unbounded type ` +
						`(${column.type}), which MySQL cannot index exactly. ` +
						`Use a surrogate column.id() and keep this value outside the shared primary key.`,
					table: table.name,
					column: column.name,
				});
				continue;
			}
			total += bytes;
		}
		if (total > MYSQL_MAX_KEY_BYTES) {
			issues.push({
				level: "error",
				code: "unportable_primary_key_width",
				message:
					`The primary key of "${table.name}" needs ${total} bytes, above InnoDB's ` +
					`${MYSQL_MAX_KEY_BYTES}-byte ceiling. Narrow a key member or use a surrogate column.id().`,
				table: table.name,
			});
		}
	}
};

const validateEmptyKeys = (tables: TableIR[], issues: SchemaIssue[]): void => {
	for (const table of tables) {
		for (const collection of [table.indexes, table.uniques]) {
			for (const entry of collection) {
				if (entry.columns.length === 0 && !entry.expressions?.length) {
					issues.push({
						level: "error",
						code: "empty_key_columns",
						message:
							`"${entry.name}" on "${table.name}" declares no columns and no expressions — ` +
							`it would render as "()". Give .on(...) at least one column, or drop it.`,
						table: table.name,
						constraint: entry.name,
					});
				}
			}
		}
	}
};

const validateNotNullForeignKeyCycles = (
	tables: TableIR[],
	issues: SchemaIssue[],
): void => {
	const byName = new Map(tables.map((table) => [table.name, table]));
	/** Edges a row can never satisfy at insert time (all FK columns NOT NULL). */
	const hardEdges = new Map<string, Set<string>>();
	for (const table of tables) {
		const targets = new Set<string>();
		for (const foreignKey of table.foreignKeys) {
			const allNotNull = foreignKey.columns.every((ref) => {
				const column = findColumnByName(table, ref.name);
				return column ? !column.nullable : false;
			});
			if (allNotNull && foreignKey.references.table !== table.name) {
				targets.add(foreignKey.references.table);
			}
		}
		hardEdges.set(table.name, targets);
	}

	const state = new Map<string, "visiting" | "done">();
	const reported = new Set<string>();
	const stack: string[] = [];
	const visit = (name: string): void => {
		if (state.get(name) === "done") return;
		if (state.get(name) === "visiting") {
			const cycle = [...stack.slice(stack.indexOf(name)), name];
			const key = [...cycle].sort().join(">");
			if (!reported.has(key)) {
				reported.add(key);
				issues.push({
					level: "error",
					code: "uninsertable_foreign_key_cycle",
					message:
						`Foreign-key cycle ${cycle.join(" -> ")} has a NOT NULL column on every edge, so no ` +
						`row can be inserted into any of these tables: the first row of each needs a row in ` +
						`the next to already exist. Neither target supports the deferral that would allow it ` +
						`(InnoDB has no deferred foreign-key check). Make at least one participating foreign-key ` +
						`column nullable, or break the cycle.`,
					table: name,
				});
			}
			return;
		}
		state.set(name, "visiting");
		stack.push(name);
		for (const target of hardEdges.get(name) ?? []) {
			if (byName.has(target)) visit(target);
		}
		stack.pop();
		state.set(name, "done");
	};
	for (const table of tables) visit(table.name);
};

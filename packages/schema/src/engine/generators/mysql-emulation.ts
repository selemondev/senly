// One shared MySQL planner, so generators and validators can't derive different database shapes.
import type { ColumnIR, ExpressionIR, TableIR } from "../ir.js";
import { mysqlEnumCheckName } from "../validators/derived-names.js";
import { quoteIdentifier } from "../validators/identifiers.js";
import { stringLiteral } from "./literals.js";

export const expressionColumns = (
	expression: ExpressionIR,
	into: Set<string> = new Set(),
): Set<string> => {
	switch (expression.kind) {
		case "column":
			into.add(expression.name);
			break;
		case "binary":
			expressionColumns(expression.left, into);
			expressionColumns(expression.right, into);
			break;
		case "logical":
			for (const item of expression.expressions) expressionColumns(item, into);
			break;
		case "not":
		case "is_null":
		case "is_not_null":
		case "in":
		case "not_in":
		case "like":
		case "matches":
			expressionColumns(expression.expression, into);
			break;
		default:
			break;
	}
	return into;
};

const renderMysqlEnumType = (values: readonly string[]): string =>
	`enum(${values.map((value) => stringLiteral("mysql", value)).join(", ")})`;

/** Columns whose MySQL storage type needs a CHECK to match PostgreSQL. */
export const mysqlColumnHasDomainCheck = (column: ColumnIR): boolean =>
	column.type === "uuid" ||
	column.type === "boolean" ||
	column.type === "string" ||
	column.type === "text" ||
	column.type === "timestamp" ||
	column.type === "timestamptz" ||
	column.type === "date" ||
	column.type === "enum";

export const renderColumnType = (
	dialect: "postgres" | "mysql",
	column: ColumnIR,
): string => {
	if (column.array) {
		throw new Error(
			`unsupported_array_column: Column "${column.name}" is an SQL array; compile the schema before rendering types.`,
		);
	}
	if (column.type === "uuid") {
		return dialect === "postgres"
			? "uuid"
			: "varchar(36) character set ascii collate ascii_bin";
	}
	if (column.type === "string" || column.type === "enum") {
		if (column.type === "enum" && dialect === "postgres" && column.enumName) {
			return quoteIdentifier(dialect, column.enumName);
		}
		if (
			column.type === "enum" &&
			dialect === "mysql" &&
			column.enumValues?.length
		) {
			return renderMysqlEnumType(column.enumValues);
		}
		const type = `varchar(${column.length ?? 191})`;
		return column.type === "string"
			? dialect === "postgres"
				? `${type} collate pg_catalog.ucs_basic`
				: `${type} character set utf8mb4 collate utf8mb4_0900_bin`
			: type;
	}
	if (column.type === "text") {
		return dialect === "postgres"
			? "text collate pg_catalog.ucs_basic"
			: "text character set utf8mb4 collate utf8mb4_0900_bin";
	}
	if (column.type === "id") {
		return dialect === "postgres" ? "bigserial" : "bigint";
	}
	if (column.type === "integer") {
		if (dialect === "postgres" && column.autoIncrement) return "serial";
		return "integer";
	}
	if (column.type === "bigint") {
		if (dialect === "postgres" && column.autoIncrement) return "bigserial";
		return "bigint";
	}
	if (column.type === "boolean") return "boolean";
	if (column.type === "timestamp") {
		return dialect === "postgres"
			? "timestamp(6) without time zone"
			: "datetime(6)";
	}
	if (column.type === "timestamptz") {
		return dialect === "postgres"
			? "timestamp(6) with time zone"
			: "datetime(6)";
	}
	if (column.type === "date") return "date";
	if (column.type === "json") {
		return dialect === "postgres" ? "jsonb" : "json";
	}
	if (column.type === "decimal") {
		return `decimal(${column.precision ?? 65}, ${column.scale ?? 30})`;
	}

	const unhandled: never = column.type;
	throw new Error(
		`No SQL rendering for column type "${String(unhandled)}" (column "${column.name}"). Add a branch to renderColumnType.`,
	);
};

// InnoDB caps keys at 3072 bytes and needs a prefix for TEXT; PostgreSQL has neither limit.
// Only non-unique indexes get prefixes, since a prefix would weaken a unique key's equality.

/** InnoDB's hard maximum index key length, in bytes (DYNAMIC row format). */
export const MYSQL_MAX_KEY_BYTES = 3072;
/** Widest encoding of one character under utf8mb4. */
export const MYSQL_BYTES_PER_CHAR = 4;
/** Prefix length for non-unique key parts: 191 * 4 = 764 bytes, always legal. */
export const MYSQL_INDEX_PREFIX_CHARS = 191;

/** Types InnoDB refuses to index without a prefix length (`ER_BLOB_KEY_WITHOUT_LENGTH`). */
export const MYSQL_UNBOUNDED_KEY_TYPES = new Set([
	"json",
	"text",
	"tinytext",
	"mediumtext",
	"longtext",
	"blob",
	"longblob",
]);

/** Bytes a column adds to an index key, or `null` for unbounded TEXT/BLOB types. */
export const mysqlKeyBytes = (column: ColumnIR | undefined): number | null => {
	if (!column) return null;
	// ENUM stores a 1- or 2-byte index, so handle it before the unknown-type fallback takes the whole budget.
	if (column.type === "enum" && !column.array && column.enumValues?.length) {
		return column.enumValues.length <= 255 ? 1 : 2;
	}
	const type = renderColumnType("mysql", column);
	const varchar = /^(?:varchar|char)\((\d+)\)/.exec(type);
	if (varchar?.[1]) return Number(varchar[1]) * MYSQL_BYTES_PER_CHAR + 2;
	if (type === "binary(32)") return 32;
	if (MYSQL_UNBOUNDED_KEY_TYPES.has(type.split(" ", 1)[0] ?? type)) return null;
	if (type === "bigint") return 8;
	if (type === "integer") return 4;
	if (type === "boolean" || type === "tinyint") return 1;
	if (type.startsWith("timestamp")) return 8;
	if (type.startsWith("datetime")) return 8;
	if (type === "date") return 3;
	if (type.startsWith("decimal")) return 30;
	return MYSQL_MAX_KEY_BYTES; // Unknown: assume it needs the whole budget.
};

export interface MysqlKeyPart {
	column: string;
	bytes: number;
	prefixed: boolean;
	/** Legacy pinned schemas add a hash column behind a narrowed unique member. */
	hashed: boolean;
}

/** Fits index members into InnoDB key parts: TEXT is always narrowed, bounded members only when over budget. */
export const mysqlKeyParts = (
	table: TableIR,
	members: readonly { name: string }[],
	unique: boolean,
	reservedBytes: number,
): MysqlKeyPart[] => {
	const prefixBytes = MYSQL_INDEX_PREFIX_CHARS * MYSQL_BYTES_PER_CHAR + 2;
	const hashBytes = 32;
	const narrow = (column: string): MysqlKeyPart => ({
		column,
		bytes: prefixBytes + (unique ? hashBytes : 0),
		prefixed: true,
		hashed: unique,
	});

	const parts: MysqlKeyPart[] = members.map((member) => {
		const column = Object.values(table.columns).find(
			(candidate) => candidate.name === member.name,
		);
		const bytes = mysqlKeyBytes(column);
		if (bytes === null) return narrow(member.name);
		return { column: member.name, bytes, prefixed: false, hashed: false };
	});

	const total = () =>
		parts.reduce((sum, part) => sum + part.bytes, reservedBytes);
	while (total() > MYSQL_MAX_KEY_BYTES) {
		let widest = -1;
		for (const [position, part] of parts.entries()) {
			if (part.bytes <= prefixBytes + (unique ? hashBytes : 0)) continue;
			if (widest < 0 || part.bytes > (parts[widest]?.bytes ?? 0)) {
				widest = position;
			}
		}
		const target = widest >= 0 ? parts[widest] : undefined;
		if (!target) {
			throw new Error(
				`Index on "${table.name}" (${members.map((member) => member.name).join(", ")}) cannot be made to fit MySQL's ${MYSQL_MAX_KEY_BYTES}-byte key limit.`,
			);
		}
		parts[widest] = narrow(target.column);
	}

	return parts;
};

/** Drops `IS NOT NULL` on key members (MySQL treats NULL keys as distinct), avoiding `ER_CANNOT_ADD_FOREIGN`. */
export const simplifyMysqlPredicate = (
	where: ExpressionIR,
	keyColumns: ReadonlySet<string>,
): ExpressionIR | undefined => {
	const isRedundant = (term: ExpressionIR): boolean =>
		term.kind === "is_not_null" &&
		term.expression.kind === "column" &&
		keyColumns.has(term.expression.name);

	if (isRedundant(where)) return undefined;
	if (where.kind !== "logical" || where.operator !== "and") return where;
	const kept = where.expressions.filter((term) => !isRedundant(term));
	if (kept.length === where.expressions.length) return where;
	if (kept.length === 0) return undefined;
	if (kept.length === 1) return kept[0];
	return { ...where, expressions: kept };
};

export const mysqlEnumCheckedColumns = (table: TableIR): ColumnIR[] =>
	Object.values(table.columns).filter(
		(column) =>
			column.type === "enum" && !column.array && !!column.enumValues?.length,
	);

export interface MysqlEnumDomainCheck {
	/** Must be unique schema-wide (MySQL error 3822). */
	name: string;
	column: string;
	/** Already quoted and escaped for MySQL. */
	expression: string;
}

/**
 * MySQL stores a CHECK's string literals backslash-escaped and re-reads them under NO_BACKSLASH_ESCAPES, so a quote
 * fails to parse and a backslash doubles on every rewrite of the table. Hex literals read back unchanged.
 */
const mysqlCheckLiteral = (value: string): string => {
	// Rendered either way: it rejects text no SQL literal can hold.
	const literal = stringLiteral("mysql", value);
	if (!/['\\]/.test(value)) return literal;
	return `0x${Array.from(new TextEncoder().encode(value), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
};

/** Enum CHECKs, since MySQL's ENUM only rejects bad values under a strict `sql_mode` that any session can relax. */
export const mysqlEnumDomainChecks = (table: TableIR): MysqlEnumDomainCheck[] =>
	mysqlEnumCheckedColumns(table).map((column) => ({
		name: mysqlEnumCheckName(table.name, column.name),
		column: column.name,
		expression:
			`${quoteIdentifier("mysql", column.name)} in ` +
			`(${(column.enumValues ?? []).map(mysqlCheckLiteral).join(", ")})`,
	}));

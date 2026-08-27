/**
 * This module centralizes the MySQL key planning, predicate simplification,
 * enum checks, and blocked-column analysis consumed by generators and
 * validators. Keeping one descriptor prevents paths from deriving
 * different database shapes.
 */
import type { ColumnIR, ExpressionIR, TableIR } from "@/engine/ir";
import { mysqlEnumCheckName } from "@/engine/validators/derived-names";
import { quoteIdentifier } from "@/engine/validators/identifiers";
import { stringLiteral } from "./literals";

/** Every column name an expression reads. */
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

/* ────────────────────────── MySQL index portability ──────────────────────────
 *
 * InnoDB caps an index key at 3072 bytes and refuses to index a BLOB/TEXT
 * column without a prefix length. PostgreSQL has neither limit.
 *
 * A non-unique index is only an access path, so prefix key parts can make it
 * portable without changing accepted writes. A unique index is a constraint;
 * prefixing or hashing would weaken exact equality. The compiler refuses a
 * unique key that cannot fit in full.

 */

/** InnoDB's hard maximum index key length, in bytes (DYNAMIC row format). */
export const MYSQL_MAX_KEY_BYTES = 3072;
/** Widest encoding of one character under utf8mb4. */
export const MYSQL_BYTES_PER_CHAR = 4;
/** Prefix length for non-unique key parts: 191 * 4 = 764 bytes, always legal. */
export const MYSQL_INDEX_PREFIX_CHARS = 191;

/**
 * MySQL types that have no bounded length and therefore cannot be a whole
 * index key part — InnoDB refuses to index them without a prefix length
 * (`ER_BLOB_KEY_WITHOUT_LENGTH`). See {@link mysqlKeyBytes}.
 *
 * Deliberately a SEPARATE set from the expression-default types in `sql.ts`,
 * whose members happen to coincide today. The two answer different questions,
 * and sharing one set meant that adding a type to the DEFAULT rule silently
 * changed how indexes were planned. `geometry` there is the case that proves
 * it: MySQL rejects a literal default on it, but it is spatially indexable and
 * is not a member here.
 */
export const MYSQL_UNBOUNDED_KEY_TYPES = new Set([
	"json",
	"text",
	"tinytext",
	"mediumtext",
	"longtext",
	"blob",
	"longblob",
]);

/**
 * Bytes a column contributes to an index key, or `null` when the type has no
 * bound (TEXT/BLOB) and therefore cannot be a whole key part at all.
 */
export const mysqlKeyBytes = (column: ColumnIR | undefined): number | null => {
	if (!column) return null;
	// An ENUM is stored as its internal index number — "1 or 2 bytes, depending
	// on the number of enumeration values" — not as the member text, so it costs
	// a key far less than the `varchar(n)` this used to render it as. Checked
	// before the rendered type, whose `enum('A','B')` text would otherwise fall
	// through to the unknown-type branch and claim the entire key budget.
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
	/** The column this member came from. */
	column: string;
	bytes: number;
	/** Set when the member had to be narrowed to a prefix key part. */
	prefixed: boolean;
	/** Legacy pinned schemas add a hash column behind a narrowed unique member. */
	hashed: boolean;
}

/**
 * Turn an index's column members into MySQL key parts that fit InnoDB's rules.
 *
 * Unbounded (TEXT) members must always be repaired; bounded members are only
 * repaired if the key as a whole exceeds the byte budget, widest first, so the
 * emitted DDL stays as close to the declaration as MySQL permits.
 */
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
		// An unbounded member (TEXT/BLOB) can never be a whole key part at all.
		if (bytes === null) return narrow(member.name);
		return { column: member.name, bytes, prefixed: false, hashed: false };
	});

	const total = () =>
		parts.reduce((sum, part) => sum + part.bytes, reservedBytes);
	// Narrow the widest member that narrowing would actually shrink, until the
	// key fits.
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

/**
 * Drop `<column> IS NOT NULL` conjuncts naming a column that is itself a member
 * of the unique key.
 *
 * MySQL's unique indexes treat every NULL key part as distinct, so such a row
 * is already outside the constraint — the term is pure redundancy. Removing it
 * is what keeps the emulation legal: a generated column may not read a column
 * that a foreign key sets to NULL on delete (`ER_CANNOT_ADD_FOREIGN`), and
 * before this the generator emitted exactly that collision against its own
 * output. When nothing is left, the predicate disappears and a plain unique
 * index is emitted.
 */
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

/** The enum columns the MySQL lowering adds an independent domain CHECK to. */
export const mysqlEnumCheckedColumns = (table: TableIR): ColumnIR[] =>
	Object.values(table.columns).filter(
		(column) =>
			column.type === "enum" && !column.array && !!column.enumValues?.length,
	);

/** One MySQL enum-domain CHECK. See {@link mysqlEnumDomainChecks}. */
export interface MysqlEnumDomainCheck {
	/** Derived constraint name. Schema-wide unique, per MySQL error 3822. */
	name: string;
	/** Physical column the domain constrains. */
	column: string;
	/** `\`col\` in ('A', 'B')`, already quoted and escaped for MySQL. */
	expression: string;
}

/**
 * A CHECK per enum column, re-stating the domain the ENUM type already names.
 *
 * ## Why a second mechanism for the same rule
 *
 * MySQL's ENUM enforcement is `sql_mode`-dependent, and `sql_mode` is a SESSION
 * variable. Measured on `mysql:9.7` (9.7.2):
 *
 *     set session sql_mode='';
 *     insert into e values ('zzz');      -- no error
 *     select concat('[',v,']') from e;   -- []
 *
 * The out-of-list value is silently coerced to the empty string. Under the
 * default mode the same insert fails as `1265 (01000)` — and SQLSTATE class 01
 * is a WARNING class. Strict mode is the only thing promoting it to an error.
 *
 * That makes the enum domain the one guarantee in `CLOSING.md` §1 that any
 * application connection could switch off for itself, at any time, long after
 * the migration ran. A precondition checked at migrate time cannot close it,
 * because the setting is not fixed at migrate time.
 *
 * A CHECK is not `sql_mode`-dependent. Measured in the same relaxed session:
 *
 *     ERROR 3819 (HY000): Check constraint 'e_chk_1' is violated.
 *
 * ## Why BOTH, rather than replacing ENUM with varchar + CHECK
 *
 * Replacing it would re-open the two divergences the ENUM was introduced to
 * close (see `renderMysqlEnumType` above): the drizzle generator emits
 * `mysqlEnum(...)`, so a varchar here would once again describe a different
 * database than the migration builds; and ENUM's index-number ordering matches
 * Postgres' declaration-order enum ordering, which a varchar's lexical sort
 * does not. Verified both survive the addition: with the CHECK in place, legal
 * values still store, NULL still passes on a nullable column (`NULL in (...)`
 * is NULL, not false), and `order by` on `enum('zebra','apple')` still returns
 * `zebra,apple` rather than the lexical `apple,zebra`.
 *
 * So the CHECK is purely additive. It costs one constraint per enum column and
 * removes the only session-tamperable guarantee in the set.
 *
 * PostgreSQL gets nothing here: its named enum type rejects an out-of-list
 * value itself ("invalid input value for enum"), and has no equivalent switch.
 *
 * ## Why this returns data rather than SQL text
 *
 * Exported as a descriptor rather than as SQL text because there are TWO MySQL
 * artifacts and both must carry these: the SQL generator's `schema.sql`, and
 * the drizzle schema that `drizzle-kit` turns into the migrations which
 * actually build the database. Emitting the CHECK in only one of them would
 * recreate the exact "two generated artifacts, two different databases,
 * nothing failing" divergence that `renderMysqlEnumType` documents.
 */
export const mysqlEnumDomainChecks = (table: TableIR): MysqlEnumDomainCheck[] =>
	mysqlEnumCheckedColumns(table).map((column) => ({
		name: mysqlEnumCheckName(table.name, column.name),
		column: column.name,
		expression:
			`${quoteIdentifier("mysql", column.name)} in ` +
			`(${(column.enumValues ?? []).map((value) => stringLiteral("mysql", value)).join(", ")})`,
	}));

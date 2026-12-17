import type { Dialect, SchemaIssue } from "../ir.js";

const identifierPattern = /^[A-Za-z][A-Za-z0-9_]*$/;
const unsafeIdentifierPattern = /['";`().\s-]/;
const reserved = new Set([
	"select",
	"insert",
	"update",
	"delete",
	"drop",
	"table",
	"from",
	"where",
	"index",
	"constraint",
	"primary",
	"foreign",
	"references",
	"order",
	"group",
	"user",
]);

/** 63 is safe on both targets: PostgreSQL silently truncates past it and MySQL errors past 64. */
export const IDENTIFIER_MAX_LENGTH = 63;

export const truncateIdentifier = (value: string): string =>
	value.slice(0, IDENTIFIER_MAX_LENGTH);

export const isDangerousObjectKey = (value: string): boolean =>
	value === "__proto__" || value === "constructor" || value === "prototype";

const isString = (value: unknown): value is string =>
	Object(value) !== value &&
	Object.prototype.toString.call(value) === "[object String]";

const isValidIdentifierName = (value: string): boolean =>
	value.length > 0 &&
	value.trim() === value &&
	!value.includes("\0") &&
	!isDangerousObjectKey(value) &&
	identifierPattern.test(value) &&
	!unsafeIdentifierPattern.test(value) &&
	!reserved.has(value.toLowerCase());

export const isValidIdentifier = (value: unknown): value is string =>
	isString(value) && isValidIdentifierName(value);

export const quoteIdentifier = (dialect: Dialect, value: string): string => {
	if (!isValidIdentifierName(value)) {
		throw new Error(
			`Invalid identifier "${value}". Use letters, numbers, and underscores, starting with a letter.`,
		);
	}
	const quote = dialect === "postgres" ? '"' : "`";
	return `${quote}${truncateIdentifier(value)}${quote}`;
};

// STRUCTURAL: names come off objects that only claim to be IR, so `string` is the claim this checks.
export const validateIdentifier = (
	issues: SchemaIssue[],
	value: unknown,
	code: string,
	message: string,
	context: Pick<SchemaIssue, "table" | "column" | "plugin"> = {},
): void => {
	if (!isValidIdentifier(value)) {
		issues.push({ level: "error", code, message, ...context });
		return;
	}

	if (value.length > IDENTIFIER_MAX_LENGTH) {
		issues.push({
			level: "error",
			code: "identifier_too_long",
			message: `Identifier "${value}" is ${value.length} characters; the limit is ${IDENTIFIER_MAX_LENGTH} (Postgres truncates silently, MySQL rejects). Give it an explicit shorter name.`,
			...context,
		});
	}
};

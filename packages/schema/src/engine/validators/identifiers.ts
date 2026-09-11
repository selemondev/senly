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

/**
 * The strictest identifier length across the dialects we generate for.
 *
 * Postgres truncates at 63 bytes SILENTLY — the object is created under a name
 * nobody wrote, behind drizzle-kit's back. MySQL's limit is 64 and it ERRORS
 * (1059). 63 is therefore the only length that is safe everywhere, and the one
 * a name must be checked against before it reaches either.
 */
export const IDENTIFIER_MAX_LENGTH = 63;

export const truncateIdentifier = (value: string): string =>
	value.slice(0, IDENTIFIER_MAX_LENGTH);

export const isDangerousObjectKey = (value: string): boolean =>
	value === "__proto__" || value === "constructor" || value === "prototype";

export const isValidIdentifier = (value: unknown): value is string =>
	typeof value === "string" &&
	value.length > 0 &&
	value.trim() === value &&
	!value.includes("\0") &&
	!isDangerousObjectKey(value) &&
	identifierPattern.test(value) &&
	!unsafeIdentifierPattern.test(value) &&
	!reserved.has(value.toLowerCase());

export const quoteIdentifier = (dialect: Dialect, value: string): string => {
	if (!isValidIdentifier(value)) {
		throw new Error(
			`Invalid identifier "${value}". Use letters, numbers, and underscores, starting with a letter.`,
		);
	}
	const quote = dialect === "postgres" ? '"' : "`";
	return `${quote}${truncateIdentifier(value)}${quote}`;
};

// STRUCTURAL: names reach here off objects that only claim to be IR — the
// compiler's `toTableIR` checks a table's own name and nothing below it — so
// `string` is the claim this call exists to check.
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

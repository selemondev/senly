import type { ColumnIR, Dialect, JsonValue } from "../ir.js";

/**
 * A default reduced to one comparable spelling. `reliable` is false when the catalog text could not be
 * parsed, or the value is a date or time literal whose spelling the database rewrites.
 */
export interface CanonicalDefault {
	value: string | null;
	reliable: boolean;
}

const NOW = "now()";
const NUMERIC_TYPES = new Set(["id", "integer", "bigint", "decimal"]);
const TEMPORAL_TYPES = new Set(["date", "timestamp", "timestamptz"]);

const canonicalNumber = (text: string): string | null => {
	const match = /^(-?)0*(\d+?)(?:\.(\d*?)0*)?$/.exec(text.trim());
	if (!match) return null;
	const [, sign, whole, fraction] = match;
	const digits = fraction ? `${whole}.${fraction}` : whole;
	return digits === "0" ? "0" : `${sign}${digits}`;
};

const isJsonObject = (
	value: JsonValue,
): value is { readonly [key: string]: JsonValue } =>
	Object.prototype.toString.call(value) === "[object Object]";

const sortKeys = (value: JsonValue): JsonValue => {
	if (Array.isArray(value)) return value.map(sortKeys);
	if (!isJsonObject(value)) return value;
	return Object.fromEntries(
		Object.entries(value)
			.toSorted(([left], [right]) => (left < right ? -1 : 1))
			.map(([key, entry]) => [key, sortKeys(entry)]),
	);
};

// jsonb stores keys reordered and re-spaced, so both sides compare as sorted, compact JSON.
const canonicalJson = (text: string): string | null => {
	try {
		return JSON.stringify(sortKeys(JSON.parse(text)));
	} catch {
		return null;
	}
};

/** Reads an unquoted literal the way the column type stores it. */
const byType = (column: ColumnIR, raw: string): CanonicalDefault => {
	if (column.type === "boolean") {
		const truthy = ["true", "t", "1"].includes(raw.toLowerCase());
		const falsy = ["false", "f", "0"].includes(raw.toLowerCase());
		if (truthy || falsy) return { value: truthy ? "1" : "0", reliable: true };
		return { value: raw, reliable: false };
	}
	if (NUMERIC_TYPES.has(column.type)) {
		const value = canonicalNumber(raw);
		return value === null
			? { value: raw, reliable: false }
			: { value, reliable: true };
	}
	if (column.type === "json") {
		const value = canonicalJson(raw);
		return value === null
			? { value: raw, reliable: false }
			: { value, reliable: true };
	}
	return { value: raw, reliable: !TEMPORAL_TYPES.has(column.type) };
};

/** The declared default in the spelling `liveDefault` produces. */
export const expectedDefault = (column: ColumnIR): CanonicalDefault => {
	const declared = column.default;
	if (!declared) return { value: null, reliable: true };
	if (declared.kind === "now") return { value: NOW, reliable: true };
	if (declared.kind === "json") {
		return byType(column, JSON.stringify(declared.value));
	}
	if (declared.value === null) return { value: null, reliable: true };
	return byType(column, String(declared.value));
};

/** Strips parentheses that wrap the whole expression. */
const unwrap = (text: string): string => {
	let current = text.trim();
	while (current.startsWith("(") && current.endsWith(")")) {
		let depth = 0;
		let wrapsAll = true;
		for (let index = 0; index < current.length - 1; index += 1) {
			if (current[index] === "(") depth += 1;
			else if (current[index] === ")") depth -= 1;
			if (depth === 0) {
				wrapsAll = false;
				break;
			}
		}
		if (!wrapsAll) break;
		current = current.slice(1, -1).trim();
	}
	return current;
};

const POSTGRES_NOW =
	/^(?:statement_timestamp\(\)|now\(\)|transaction_timestamp\(\)|current_timestamp(?:\(\d\))?|timezone\('utc'(?:::text)?,\s*(?:statement_timestamp|now)\(\)\))$/i;
// A literal followed by any casts: `'x'::character varying`, `'{}'::jsonb`, `'-1'::integer`.
const POSTGRES_LITERAL = /^'((?:[^']|'')*)'(?:::[\w ."[\]()]+)*$/;
const POSTGRES_NUMBER = /^(-?\d+(?:\.\d+)?)(?:::[\w ."()]+)*$/;

/** The catalog's default text in the spelling `expectedDefault` produces. */
export const liveDefault = (
	dialect: Dialect,
	column: ColumnIR,
	text: string | null,
): CanonicalDefault => {
	if (text === null) return { value: null, reliable: true };
	if (dialect === "mysql") {
		if (/^current_timestamp(?:\(\d\))?$/i.test(text.trim())) {
			return { value: NOW, reliable: true };
		}
		// Expression defaults read back as `_utf8mb4\'...\'`.
		const expression = /^_utf8mb4\\'(.*)\\'$/s.exec(text);
		if (expression?.[1] !== undefined) {
			return byType(
				column,
				expression[1].replaceAll("\\'", "'").replaceAll("\\\\", "\\"),
			);
		}
		return byType(column, text);
	}
	const trimmed = unwrap(text);
	if (/^null(?:::.*)?$/i.test(trimmed)) return { value: null, reliable: true };
	if (POSTGRES_NOW.test(trimmed)) return { value: NOW, reliable: true };
	const literal = POSTGRES_LITERAL.exec(trimmed);
	if (literal?.[1] !== undefined) {
		return byType(column, literal[1].replaceAll("''", "'"));
	}
	const number = POSTGRES_NUMBER.exec(trimmed);
	if (number?.[1] !== undefined) return byType(column, number[1]);
	if (/^(?:true|false)$/i.test(trimmed)) return byType(column, trimmed);
	return { value: trimmed, reliable: false };
};

/**
 * Driver values to wire cells, shared by the row explorer and the SQL console
 * so a console result and an explorer page are byte-identical in shape.
 *
 * This cannot live in `contract.ts`: that module is imported by the browser
 * bundle and stays free of node APIs.
 */
import type { CellValue } from "./contract";

/**
 * Encode a driver value as the JSON-safe cell the contract describes. The
 * driver has already told us what a value is: `Date` for timestamps, a decimal
 * string for `numeric`, `bigint` or a string for `int8`, bytes for `bytea`,
 * parsed objects for `json`/`jsonb`.
 */
export const encodeCell = (value: unknown): CellValue => {
	if (value === null || value === undefined) return null;
	if (typeof value === "string" || typeof value === "boolean") return value;
	// NaN and ±Infinity (float8) have no JSON form; their text form does.
	if (typeof value === "number") {
		return Number.isFinite(value) ? value : String(value);
	}
	if (typeof value === "bigint") return value.toString();
	if (value instanceof Date) return value.toISOString();
	if (value instanceof Uint8Array) {
		return { $bytes: toBase64(value), length: value.byteLength };
	}
	if (Array.isArray(value)) return value.map(encodeCell);
	if (value instanceof Object) {
		const encoded: Record<string, CellValue> = {};
		for (const [key, nested] of Object.entries(value)) {
			encoded[key] = encodeCell(nested);
		}
		return encoded;
	}
	return String(value);
};

/** `"…"` — the two quotes JSON puts around every string. */
const QUOTE_COST = 2;
/** Longer than any number's JSON text, so pricing one never stringifies it. */
const NUMBER_COST = 24;
/** `null`, `true`/`false`, `"1970-01-01T00:00:00.000Z"`. */
const NULL_COST = 4;
const BOOLEAN_COST = 5;
const DATE_COST = 26;
/** `{"$bytes":"…","length":…}` around the base64 payload. */
const BYTES_COST = 26 + NUMBER_COST;
/** `[]`/`{}`, plus a separator per member and `":"` per key. */
const BRACKET_COST = 2;
const SEPARATOR_COST = 1;
const KEY_COST = QUOTE_COST + 2;
/** A driver value the encoder can only stringify; none of them are long. */
const OPAQUE_COST = 32;

/**
 * What {@link encodeCell} would cost, priced BEFORE it is paid: a `bytea` cell
 * is measured from `byteLength`, never by base64-encoding it and asking how
 * long the answer came out. That is the whole point of the function — the
 * console's byte budget exists to stop a value from being materialized, and a
 * budget that has to build the value to price it cannot do that.
 *
 * Counted in JS string units, which is what the connector actually holds in
 * memory and then copies again through `JSON.stringify`. A UTF-8 copy of the
 * same payload can be larger, so this is a ceiling on the console's own
 * footprint, not a Content-Length.
 *
 * And a ceiling on the tree, not on the body: a string is charged its own
 * length because that is what the encoded rows hold — the encoder carries
 * strings by reference — while `JSON.stringify` escapes `"`, `\` and the C0
 * controls on the way out. Measured over 8 MiB of priced text, ordinary prose
 * serializes at 1.0x, quote- or backslash-heavy text at 1.9x, and a column of
 * `chr(1)` at 5.7x (`\u0001` is six characters, and Postgres stores it where
 * it refuses `chr(0)`). Charging that worst case blindly would truncate
 * ordinary text at 1.3 MiB of the 8, and charging it honestly needs a pass
 * over every character of every cell — about 6x this function's cost, on the
 * hot path of every cell of every row. So the overflow is left unpriced and
 * named as a residual in the studio design note instead.
 */
export const cellCost = (value: unknown): number => {
	if (value === null || value === undefined) return NULL_COST;
	if (typeof value === "string") return value.length + QUOTE_COST;
	if (typeof value === "boolean") return BOOLEAN_COST;
	if (typeof value === "number" || typeof value === "bigint") {
		return NUMBER_COST;
	}
	if (value instanceof Date) return DATE_COST;
	// base64 is four characters per three bytes, rounded up to the padding.
	if (value instanceof Uint8Array) {
		return BYTES_COST + Math.ceil(value.byteLength / 3) * 4;
	}
	if (Array.isArray(value)) {
		let total = BRACKET_COST;
		for (const item of value) total += cellCost(item) + SEPARATOR_COST;
		return total;
	}
	if (value instanceof Object) {
		let total = BRACKET_COST;
		for (const [key, nested] of Object.entries(value)) {
			total += key.length + KEY_COST + SEPARATOR_COST + cellCost(nested);
		}
		return total;
	}
	return OPAQUE_COST;
};

/**
 * Chunked so a wide `bytea` cannot blow the argument limit `fromCharCode`
 * spreads into: 8 KiB of bytes per call, which is well inside every engine's
 * bound and still one pass over the buffer.
 */
const BASE64_CHUNK_BYTES = 8192;

const toBase64 = (bytes: Uint8Array): string => {
	let binary = "";
	for (let at = 0; at < bytes.length; at += BASE64_CHUNK_BYTES) {
		binary += String.fromCharCode(
			...bytes.subarray(at, at + BASE64_CHUNK_BYTES),
		);
	}
	return btoa(binary);
};

/** Milliseconds since `started`, to one decimal. */
export const elapsedSince = (started: number): number =>
	Math.round((performance.now() - started) * 10) / 10;

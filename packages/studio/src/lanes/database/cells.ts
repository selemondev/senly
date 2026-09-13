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

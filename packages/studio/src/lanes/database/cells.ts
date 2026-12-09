import type { CellValue } from "./contract";

const tagOf = Object.prototype.toString;

const isString = (value: unknown): value is string =>
	!(value instanceof Object) && tagOf.call(value) === "[object String]";

const isNumber = (value: unknown): value is number =>
	!(value instanceof Object) && tagOf.call(value) === "[object Number]";

const isBigInt = (value: unknown): value is bigint =>
	!(value instanceof Object) && tagOf.call(value) === "[object BigInt]";

// STRUCTURAL: SQL drivers yield arbitrary column values (primitives, Dates, Uint8Arrays, arrays, JSON objects).
export const encodeCell = (value: unknown): CellValue => {
	if (value === null || value === undefined) return null;
	if (isString(value) || value === true || value === false) return value;
	if (isNumber(value)) {
		return Number.isFinite(value) ? value : String(value);
	}
	if (isBigInt(value)) return value.toString();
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

const QUOTE_COST = 2;
const NUMBER_COST = 24;
const NULL_COST = 4;
const BOOLEAN_COST = 5;
const DATE_COST = 26;
const BYTES_COST = 26 + NUMBER_COST;
const BRACKET_COST = 2;
const SEPARATOR_COST = 1;
const KEY_COST = QUOTE_COST + 2;
const OPAQUE_COST = 32;

// STRUCTURAL: Estimates serialized byte cost for arbitrary SQL driver cell values.
export const cellCost = (value: unknown): number => {
	if (value === null || value === undefined) return NULL_COST;
	if (isString(value)) return value.length + QUOTE_COST;
	if (value === true || value === false) return BOOLEAN_COST;
	if (isNumber(value) || isBigInt(value)) {
		return NUMBER_COST;
	}
	if (value instanceof Date) return DATE_COST;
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

export const elapsedSince = (started: number): number =>
	Math.round((performance.now() - started) * 10) / 10;

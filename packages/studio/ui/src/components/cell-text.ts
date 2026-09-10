/**
 * Value-shape helpers shared by the grid and the cell renderer: physical type
 * classification (postgres reports both SQL names like `character varying` and
 * udt names like `varchar`), the binary-cell predicate, and the single place
 * that decides what a cell contributes to the clipboard.
 */
import type {
	CellBytes,
	CellValue,
} from "../../../src/lanes/database/contract";

/** Types whose values read best right-aligned with tabular numerals. */
const NUMERIC_TYPES: Record<string, true> = {
	bigint: true,
	bigserial: true,
	decimal: true,
	double: true,
	"double precision": true,
	float4: true,
	float8: true,
	int: true,
	int2: true,
	int4: true,
	int8: true,
	integer: true,
	money: true,
	numeric: true,
	real: true,
	serial: true,
	serial2: true,
	serial4: true,
	serial8: true,
	smallint: true,
	smallserial: true,
};

/** Types carrying a full instant, so a reformat is an improvement. */
const TIMESTAMP_TYPES: Record<string, true> = {
	timestamp: true,
	"timestamp with time zone": true,
	"timestamp without time zone": true,
	timestamptz: true,
};

/**
 * Reduce a physical type to its bare name: drop the precision suffix
 * (`numeric(10,2)`), the array markers postgres spells two ways (`int4[]` and
 * the `_int4` udt name), and case.
 */
const bareType = (dataType: string): string => {
	const lowered = dataType.trim().toLowerCase();
	const withoutPrecision = lowered.replace(/\(.*$/, "");
	const withoutSuffix = withoutPrecision.replace(/(\s*\[\])+$/, "");
	return withoutSuffix.replace(/^_/, "").trim();
};

export const isNumericType = (dataType: string): boolean =>
	NUMERIC_TYPES[bareType(dataType)] === true;

export const isTimestampType = (dataType: string): boolean =>
	TIMESTAMP_TYPES[bareType(dataType)] === true;

/** A base64 binary cell, as the wire contract encodes `bytea`. */
export const isCellBytes = (value: CellValue): value is CellBytes => {
	if (value === null || typeof value !== "object") return false;
	if (Array.isArray(value)) return false;
	return typeof value.$bytes === "string" && typeof value.length === "number";
};

/** True for json/array cells, which need an expandable presentation. */
export const isStructuredCell = (
	value: CellValue,
): value is CellValue[] | { [key: string]: CellValue } =>
	value !== null && typeof value === "object" && !isCellBytes(value);

/**
 * Render an instant in a stable, sortable, timezone-independent form. Returns
 * `null` when the driver handed us something that is not a parseable instant,
 * so the caller can fall back to the raw text instead of inventing a date.
 */
export const formatTimestamp = (raw: string): string | null => {
	// Postgres' text form uses a space separator; ISO-8601 needs the `T`.
	const parsed = Date.parse(raw.includes("T") ? raw : raw.replace(" ", "T"));
	if (Number.isNaN(parsed)) return null;
	return new Date(parsed)
		.toISOString()
		.replace("T", " ")
		.replace(/\.\d{3}Z$/, "Z");
};

/**
 * What `Mod+C` and the popover copy button put on the clipboard. `null` copies
 * as an empty string on purpose: pasting the literal `NULL` would fabricate a
 * value that is indistinguishable from the string "NULL".
 */
export const cellToClipboardText = (value: CellValue): string => {
	if (value === null) return "";
	if (typeof value === "string") return value;
	if (typeof value === "number" || typeof value === "boolean") {
		return String(value);
	}
	if (isCellBytes(value)) return value.$bytes;
	return JSON.stringify(value, null, 2);
};

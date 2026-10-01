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
export const bareType = (dataType: string): string => {
	const lowered = dataType.trim().toLowerCase();
	const withoutPrecision = lowered.replace(/\(.*$/, "");
	const withoutSuffix = withoutPrecision.replace(/(\s*\[\])+$/, "");
	return withoutSuffix.replace(/^_/, "").trim();
};

export const isNumericType = (dataType: string): boolean =>
	NUMERIC_TYPES[bareType(dataType)] === true;

export const isTimestampType = (dataType: string): boolean =>
	TIMESTAMP_TYPES[bareType(dataType)] === true;

/** `4001…4267`: a uuid's head and tail, where seeded and v7 ids differ. */
export const middleEllipsis = (value: string): string =>
	value.length <= 12 ? value : `${value.slice(0, 4)}…${value.slice(-4)}`;

/**
 * Postgres spells a handful of types in full words. The column header shows
 * the type in a 10px badge beside the name, where `character varying` would
 * ellipsise into nothing useful, so the canonical short spelling is what gets
 * painted — with any precision or array suffix kept, and the full spelling
 * still reachable through the header's tooltip.
 */
const TYPE_ALIASES: Record<string, string> = {
	"bit varying": "varbit",
	character: "char",
	"character varying": "varchar",
	"double precision": "float8",
	"time with time zone": "timetz",
	"time without time zone": "time",
	"timestamp with time zone": "timestamptz",
	"timestamp without time zone": "timestamp",
};

export const compactType = (dataType: string): string => {
	const suffixAt = dataType.search(/[([]/);
	const head = (suffixAt < 0 ? dataType : dataType.slice(0, suffixAt)).trim();
	const alias = TYPE_ALIASES[head.toLowerCase()];
	if (alias === undefined) return dataType.trim();
	return suffixAt < 0 ? alias : `${alias}${dataType.slice(suffixAt).trim()}`;
};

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

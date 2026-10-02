import type {
	CellBytes,
	CellValue,
} from "../../../src/lanes/database/contract";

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

const TIMESTAMP_TYPES: Record<string, true> = {
	timestamp: true,
	"timestamp with time zone": true,
	"timestamp without time zone": true,
	timestamptz: true,
};

/** Postgres writes arrays as `int4[]` or `_int4`; both reduce to the bare lowercase name. */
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

/** Keeps a uuid's head and tail, where seeded and v7 ids differ. */
export const middleEllipsis = (value: string): string =>
	value.length <= 12 ? value : `${value.slice(0, 4)}…${value.slice(-4)}`;

// Long Postgres names would ellipsise in the header's type badge, so it shows the short alias.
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

/** The wire contract encodes `bytea` as base64. */
export const isCellBytes = (value: CellValue): value is CellBytes => {
	if (value === null || typeof value !== "object") return false;
	if (Array.isArray(value)) return false;
	return typeof value.$bytes === "string" && typeof value.length === "number";
};

export const isStructuredCell = (
	value: CellValue,
): value is CellValue[] | { [key: string]: CellValue } =>
	value !== null && typeof value === "object" && !isCellBytes(value);

/** Returns null for an unparseable value so the caller shows raw text instead of inventing a date. */
export const formatTimestamp = (raw: string): string | null => {
	// Postgres' text form uses a space separator; ISO-8601 needs the `T`.
	const parsed = Date.parse(raw.includes("T") ? raw : raw.replace(" ", "T"));
	if (Number.isNaN(parsed)) return null;
	return new Date(parsed)
		.toISOString()
		.replace("T", " ")
		.replace(/\.\d{3}Z$/, "Z");
};

/** `null` copies as an empty string; a literal `NULL` would be indistinguishable from the string "NULL". */
export const cellToClipboardText = (value: CellValue): string => {
	if (value === null) return "";
	if (typeof value === "string") return value;
	if (typeof value === "number" || typeof value === "boolean") {
		return String(value);
	}
	if (isCellBytes(value)) return value.$bytes;
	return JSON.stringify(value, null, 2);
};

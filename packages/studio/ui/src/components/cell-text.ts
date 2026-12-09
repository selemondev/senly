import type {
	CellBytes,
	CellValue,
} from "../../../src/lanes/database/contract";

const NUMERIC_TYPES: ReadonlySet<string> = new Set([
	"bigint",
	"bigserial",
	"decimal",
	"double",
	"double precision",
	"float4",
	"float8",
	"int",
	"int2",
	"int4",
	"int8",
	"integer",
	"money",
	"numeric",
	"real",
	"serial",
	"serial2",
	"serial4",
	"serial8",
	"smallint",
	"smallserial",
]);

const TIMESTAMP_TYPES: ReadonlySet<string> = new Set([
	"timestamp",
	"timestamp with time zone",
	"timestamp without time zone",
	"timestamptz",
]);

export const bareType = (dataType: string): string => {
	const lowered = dataType.trim().toLowerCase();
	const withoutPrecision = lowered.replace(/\(.*$/, "");
	const withoutSuffix = withoutPrecision.replace(/(\s*\[\])+$/, "");
	return withoutSuffix.replace(/^_/, "").trim();
};

export const isNumericType = (dataType: string): boolean =>
	NUMERIC_TYPES.has(bareType(dataType));

export const isTimestampType = (dataType: string): boolean =>
	TIMESTAMP_TYPES.has(bareType(dataType));

export const middleEllipsis = (value: string): string =>
	value.length <= 12 ? value : `${value.slice(0, 4)}…${value.slice(-4)}`;

const TYPE_ALIASES: ReadonlyMap<string, string> = new Map([
	["bit varying", "varbit"],
	["character", "char"],
	["character varying", "varchar"],
	["double precision", "float8"],
	["time with time zone", "timetz"],
	["time without time zone", "time"],
	["timestamp with time zone", "timestamptz"],
	["timestamp without time zone", "timestamp"],
]);

export const compactType = (dataType: string): string => {
	const suffixAt = dataType.search(/[([]/);
	const head = (suffixAt < 0 ? dataType : dataType.slice(0, suffixAt)).trim();
	const alias = TYPE_ALIASES.get(head.toLowerCase());
	if (alias === undefined) return dataType.trim();
	return suffixAt < 0 ? alias : `${alias}${dataType.slice(suffixAt).trim()}`;
};

const isStringValue = (value: CellValue | undefined): value is string =>
	Object.prototype.toString.call(value) === "[object String]";

const isNumberValue = (value: CellValue | undefined): value is number =>
	Object.prototype.toString.call(value) === "[object Number]";

const isBooleanValue = (value: CellValue | undefined): value is boolean =>
	value === true || value === false;

const isObjectValue = (
	value: CellValue,
): value is CellBytes | { [key: string]: CellValue } =>
	Object.prototype.toString.call(value) === "[object Object]";

export const isCellBytes = (value: CellValue): value is CellBytes => {
	if (!isObjectValue(value)) return false;
	return isStringValue(value.$bytes) && isNumberValue(value.length);
};

export const isStructuredCell = (
	value: CellValue,
): value is CellValue[] | { [key: string]: CellValue } =>
	Array.isArray(value) || (isObjectValue(value) && !isCellBytes(value));

export const formatTimestamp = (raw: string): string | null => {
	const parsed = Date.parse(raw.includes("T") ? raw : raw.replace(" ", "T"));
	if (Number.isNaN(parsed)) return null;
	return new Date(parsed)
		.toISOString()
		.replace("T", " ")
		.replace(/\.\d{3}Z$/, "Z");
};

export const cellToClipboardText = (value: CellValue): string => {
	if (value === null) return "";
	if (isStringValue(value)) return value;
	if (isNumberValue(value) || isBooleanValue(value)) {
		return String(value);
	}
	if (isCellBytes(value)) return value.$bytes;
	return JSON.stringify(value, null, 2);
};

import { bareType, isTimestampType } from "./cell-text";

const WIDTH_MIN = 64;
const WIDTH_MAX = 360;
const CELL_CHAR = 7.92;
const TYPE_CHAR = 7.2;
const HEADER_CHAR = 7.2;
const CELL_PADDING = 24;
const HEADER_GAP = 6;
const SORT_ICON = 16;
const PRIMARY_KEY_BADGE = 34;
const FOREIGN_KEY_BADGE = 30;

const TEXT_MAX = 136;

const cellTextWidth = (characters: number): number =>
	Math.ceil(characters * CELL_CHAR) + CELL_PADDING;

const TYPE_WIDTHS: ReadonlyMap<string, number> = new Map([
	["uuid", cellTextWidth(9)],
	["bool", 72],
	["boolean", 72],
	["json", 104],
	["jsonb", 104],
]);
const TIMESTAMP_WIDTH = cellTextWidth(20);

const TYPE_MIN = HEADER_GAP + Math.ceil(3 * TYPE_CHAR);

type HeaderColumn = {
	header: string;
	isPrimaryKey?: boolean;
	foreignKey?: object | null;
};

const clamp = (width: number): number =>
	Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, width));

const isArrayType = (dataType: string): boolean => {
	const trimmed = dataType.trim();
	return trimmed.startsWith("_") || trimmed.endsWith("[]");
};

const headerWidth = (column: HeaderColumn): number =>
	Math.ceil(column.header.length * HEADER_CHAR) +
	CELL_PADDING +
	HEADER_GAP +
	SORT_ICON +
	(column.isPrimaryKey === true ? PRIMARY_KEY_BADGE + HEADER_GAP : 0) +
	(column.foreignKey === undefined || column.foreignKey === null
		? 0
		: FOREIGN_KEY_BADGE + HEADER_GAP);

export const headerTypeFits = (column: HeaderColumn, width: number): boolean =>
	width >= headerWidth(column) + TYPE_MIN;

export const initialColumnWidth = (
	column: HeaderColumn & { dataType: string | null },
	samples: readonly string[],
): number => {
	const name = headerWidth(column);
	if (column.dataType !== null && !isArrayType(column.dataType)) {
		if (isTimestampType(column.dataType))
			return clamp(Math.max(TIMESTAMP_WIDTH, name));
		const fixed = TYPE_WIDTHS.get(bareType(column.dataType));
		if (fixed !== undefined) return clamp(Math.max(fixed, name));
	}
	const lengths = samples.map((sample) => sample.length).sort((a, b) => a - b);
	const p90 =
		lengths.length === 0
			? 0
			: (lengths[Math.ceil(lengths.length * 0.9) - 1] ?? 0);
	return clamp(Math.max(name, Math.min(TEXT_MAX, cellTextWidth(p90))));
};

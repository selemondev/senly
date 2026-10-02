import { bareType, isTimestampType } from "./cell-text";

const WIDTH_MIN = 64;
const WIDTH_MAX = 360;
/** Monospace 12px advances 7.2px, plus the cell's 0.72px of tracking. */
const CELL_CHAR = 7.92;
/** The header's mono type label, which sets no tracking. */
const TYPE_CHAR = 7.2;
/** The 12px sans header name runs up to 7.2px a character (`phone_number` is 86px). */
const HEADER_CHAR = 7.2;
/** 8px left padding, 15px right (the resize handle's grab area) and the border. */
const CELL_PADDING = 24;
/** The header button's flex gap, paid once per item after the name. */
const HEADER_GAP = 6;
const SORT_ICON = 16;
const PRIMARY_KEY_BADGE = 34;
const FOREIGN_KEY_BADGE = 30;

/**
 * Sample-sized columns stop here, so one long text or json value never costs
 * the reader the columns after it: at 1440 with the table list open, seven
 * customers columns fit. The full value is a hover or a drag away.
 */
const TEXT_MAX = 136;

/** The column width a cell of this many characters needs. */
const cellTextWidth = (characters: number): number =>
	Math.ceil(characters * CELL_CHAR) + CELL_PADDING;

/** Types whose rendered shape is fixed; json shows a one-line preview. */
const TYPE_WIDTHS: Record<string, number> = {
	// `4001…4267`
	uuid: cellTextWidth(9),
	bool: 72,
	boolean: 72,
	json: 104,
	jsonb: 104,
};
/** `2025-12-25 09:00:00Z`, the only form `formatTimestamp` returns. */
const TIMESTAMP_WIDTH = cellTextWidth(20);

/** Room for a type label that shows at least two characters and an ellipsis. */
const TYPE_MIN = HEADER_GAP + Math.ceil(3 * TYPE_CHAR);

type HeaderColumn = {
	header: string;
	isPrimaryKey?: boolean;
	foreignKey?: object | null;
};

const clamp = (width: number): number =>
	Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, width));

/** `uuid[]` or postgres's `_uuid`: rendered as a JSON array, not its element's shape. */
const isArrayType = (dataType: string): boolean => {
	const trimmed = dataType.trim();
	return trimmed.startsWith("_") || trimmed.endsWith("[]");
};

/** What the header needs for its name, key badges and sort icon, type aside. */
const headerWidth = (column: HeaderColumn): number =>
	Math.ceil(column.header.length * HEADER_CHAR) +
	CELL_PADDING +
	HEADER_GAP +
	SORT_ICON +
	(column.isPrimaryKey === true ? PRIMARY_KEY_BADGE + HEADER_GAP : 0) +
	(column.foreignKey === undefined || column.foreignKey === null
		? 0
		: FOREIGN_KEY_BADGE + HEADER_GAP);

/**
 * Whether a column this wide has room for its type label. A label squeezed
 * below two characters reads as a stray glyph, so it is left out and the
 * header's title carries the type instead.
 */
export const headerTypeFits = (column: HeaderColumn, width: number): boolean =>
	width >= headerWidth(column) + TYPE_MIN;

/**
 * A column's first width, from what it holds instead of one constant: the
 * name always fits; fixed-shape types take their shape's width; anything else
 * takes its 90th-percentile sample up to {@link TEXT_MAX}, so one long value
 * does not widen it.
 */
export const initialColumnWidth = (
	column: HeaderColumn & { dataType: string | null },
	samples: readonly string[],
): number => {
	const name = headerWidth(column);
	if (column.dataType !== null && !isArrayType(column.dataType)) {
		if (isTimestampType(column.dataType))
			return clamp(Math.max(TIMESTAMP_WIDTH, name));
		const fixed = TYPE_WIDTHS[bareType(column.dataType)];
		if (fixed !== undefined) return clamp(Math.max(fixed, name));
	}
	const lengths = samples.map((sample) => sample.length).sort((a, b) => a - b);
	const p90 =
		lengths.length === 0
			? 0
			: (lengths[Math.ceil(lengths.length * 0.9) - 1] ?? 0);
	return clamp(Math.max(name, Math.min(TEXT_MAX, cellTextWidth(p90))));
};

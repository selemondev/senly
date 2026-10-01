import { bareType, isTimestampType } from "./cell-text";

const WIDTH_MIN = 64;
const WIDTH_MAX = 360;
/** Monospace 12px advances 7.2px; the 12px sans header averages about 7. */
const CELL_CHAR = 7.2;
const HEADER_CHAR = 7;
const CELL_PADDING = 24;
const SORT_ICON = 16;

/** Types whose rendered shape is fixed: the uuid shows as `4001…4267`. */
const TYPE_WIDTHS: Record<string, number> = {
	uuid: 120,
	bool: 72,
	boolean: 72,
	json: 240,
	jsonb: 240,
};
const TIMESTAMP_WIDTH = 168;

const clamp = (width: number): number =>
	Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, width));

/** `uuid[]` or postgres's `_uuid`: rendered as a JSON array, not its element's shape. */
const isArrayType = (dataType: string): boolean => {
	const trimmed = dataType.trim();
	return trimmed.startsWith("_") || /\[\]$/.test(trimmed);
};

/**
 * A column's first width, from what it holds instead of one constant: the
 * name always fits; fixed-shape types take their shape's width; anything else
 * takes its 90th-percentile sample, so one long value does not widen it.
 */
export const initialColumnWidth = (
	column: { header: string; dataType: string | null },
	samples: readonly string[],
): number => {
	const name =
		Math.ceil(column.header.length * HEADER_CHAR) + CELL_PADDING + SORT_ICON;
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
	return clamp(Math.max(name, Math.ceil(p90 * CELL_CHAR) + CELL_PADDING));
};

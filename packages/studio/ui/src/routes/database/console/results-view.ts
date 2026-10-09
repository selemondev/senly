/* The results panel's pure logic, kept out of the component because `ui/tests` has no DOM harness. */
import { QUERY_BYTES_MAX } from "../../../../../src/lanes/database/contract";
import type {
	CellValue,
	StatementResult,
} from "../../../../../src/lanes/database/contract";
import { isCellBytes, isStructuredCell } from "../../../components/cell-text";
import type {
	DataGridColumn,
	DataGridSort,
} from "../../../components/data-grid";
import { uniqueColumnNames } from "./columns";

const COUNT = new Intl.NumberFormat();

const SUMMARY_LIMIT = 80;

/** A line with no word in it — a `/*` opener, a rule of dashes — says nothing. */
const HAS_WORD = /\w/;

const COMMENT_MARKER = /^\s*(?:--+|\/\*+|\*+)\s*/;

/** Read off the lane's constant so the sentence can't drift from the limit it explains. */
const BYTE_BUDGET = `${QUERY_BYTES_MAX / 1024 / 1024} MiB`;

/** The column postgres names a text-format plan's single column. */
const PLAN_TEXT_COLUMN = "QUERY PLAN";

/** `explain` after leading whitespace and comments, written so a long non-EXPLAIN fails without backtracking. */
const LEADING_EXPLAIN =
	/^(?:\s|--[^\n]*|\/\*[^*]*\*+(?:[^/*][^*]*\*+)*\/)*explain\b/i;

/**
 * A text-format EXPLAIN has no row cap, so only the byte budget cuts it, and it loses plan lines, not rows.
 * Checks the SQL too, so `select 1 as "QUERY PLAN"` stays a rows page.
 */
const isPlanText = (statement: StatementResult): boolean =>
	statement.columns.length === 1 &&
	statement.columns[0] === PLAN_TEXT_COLUMN &&
	LEADING_EXPLAIN.test(statement.sql);

/** Only date and time columns carry a type; the rest stay null so every column doesn't wear an "unknown" badge. */
export const consoleGridColumns = (
	columns: string[],
	columnTypes: readonly (string | null)[],
): DataGridColumn[] =>
	uniqueColumnNames(columns).map((name, index) => ({
		id: name,
		header: name,
		dataType: columnTypes[index] ?? null,
		isPrimaryKey: false,
		nullable: true,
		foreignKey: null,
	}));

/** Kind first, then value: one column can mix numbers, text and objects, and the order must be total. */
const KIND_NUMBER = 0;
const KIND_BOOLEAN = 1;
const KIND_TEXT = 2;
const KIND_BYTES = 3;
const KIND_STRUCTURED = 4;

/**
 * Numbers that arrive as text (bigint, numeric, money), so `100` doesn't sort between `10` and `2`.
 * Deliberately narrow: no exponent, NaN, grouping, currency or padding, since each would be a guess.
 */
const NUMERIC_TEXT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

const kindOf = (value: CellValue): number => {
	if (Number.isFinite(value)) return KIND_NUMBER;
	// Numeric strings share the number kind, or json holding `1`, `"2"`, `3` would sort as 1, 3, "2".
	if (typeof value === "string") {
		return NUMERIC_TEXT.test(value) ? KIND_NUMBER : KIND_TEXT;
	}
	if (value === true || value === false) return KIND_BOOLEAN;
	if (isCellBytes(value)) return KIND_BYTES;
	if (isStructuredCell(value)) return KIND_STRUCTURED;
	return KIND_TEXT;
};

const textOf = (value: CellValue): string => {
	if (isCellBytes(value)) return value.$bytes;
	if (isStructuredCell(value)) return JSON.stringify(value);
	return String(value);
};

const ZERO_CODE = "0".charCodeAt(0);

/** The `at`-th digit, skipping the point; reads 0 past the end so `2.5` equals `2.50`. */
const digitAt = (
	text: string,
	start: number,
	point: number,
	at: number,
): number => {
	const index = start + at < point ? start + at : start + at + 1;
	return index < text.length ? text.charCodeAt(index) - ZERO_CODE : 0;
};

/** Compares digit by digit, not via `Number()`, which rounds int8 ids past 2^53 into equality. */
const compareMagnitude = (left: string, right: string): number => {
	const leftDot = left.indexOf(".");
	const leftPoint = leftDot < 0 ? left.length : leftDot;
	const rightDot = right.indexOf(".");
	const rightPoint = rightDot < 0 ? right.length : rightDot;
	let leftStart = left.startsWith("-") || left.startsWith("+") ? 1 : 0;
	while (leftStart < leftPoint && left.charCodeAt(leftStart) === ZERO_CODE) {
		leftStart += 1;
	}
	let rightStart = right.startsWith("-") || right.startsWith("+") ? 1 : 0;
	while (
		rightStart < rightPoint &&
		right.charCodeAt(rightStart) === ZERO_CODE
	) {
		rightStart += 1;
	}
	const whole = leftPoint - leftStart - (rightPoint - rightStart);
	if (whole !== 0) return whole;
	const span = Math.max(left.length - leftStart, right.length - rightStart);
	for (let at = 0; at < span; at += 1) {
		const step =
			digitAt(left, leftStart, leftPoint, at) -
			digitAt(right, rightStart, rightPoint, at);
		if (step !== 0) return step;
	}
	return 0;
};

const compareDecimalText = (left: string, right: string): number => {
	const leftNegative = left.startsWith("-");
	if (leftNegative !== right.startsWith("-")) return leftNegative ? -1 : 1;
	const magnitude = compareMagnitude(left, right);
	return leftNegative ? -magnitude : magnitude;
};

/** `String` switches to exponent form past 1e21 and under 1e-6. */
const EXPONENT = /^([+-]?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/;

/** Expands exponent form; a double's shortest round-trip text keeps its order. */
const plainDecimal = (value: CellValue): string => {
	if (typeof value === "string") return value;
	const text = String(value);
	const parts = EXPONENT.exec(text);
	if (parts === null) return text;
	const whole = parts[2] ?? "";
	const digits = whole + (parts[3] ?? "");
	const point = whole.length + Number(parts[4]);
	const sign = parts[1] ?? "";
	if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
	if (point >= digits.length) {
		return `${sign}${digits}${"0".repeat(point - digits.length)}`;
	}
	return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
};

const compareNumbers = (left: CellValue, right: CellValue): number => {
	// Two doubles compare exactly; only a text side needs the digit walk.
	if (typeof left === "number" && typeof right === "number") {
		return left - right;
	}
	return compareDecimalText(plainDecimal(left), plainDecimal(right));
};

/** NULL never reaches here: `sortRows` partitions it out first. */
export const compareCells = (left: CellValue, right: CellValue): number => {
	const leftKind = kindOf(left);
	const rightKind = kindOf(right);
	if (leftKind !== rightKind) return leftKind - rightKind;
	if (leftKind === KIND_NUMBER) return compareNumbers(left, right);
	if (leftKind === KIND_BOOLEAN) return Number(left) - Number(right);
	return textOf(left).localeCompare(textOf(right));
};

/** NULL sorts last both ways; the stable sort keeps the database's order for ties. */
export const sortRows = (
	rows: CellValue[][],
	columnIndex: number,
	direction: "asc" | "desc",
): CellValue[][] => {
	const present: CellValue[][] = [];
	const absent: CellValue[][] = [];
	for (const row of rows) {
		if ((row[columnIndex] ?? null) === null) absent.push(row);
		else present.push(row);
	}
	const sign = direction === "asc" ? 1 : -1;
	present.sort(
		(left, right) =>
			sign *
			compareCells(left[columnIndex] ?? null, right[columnIndex] ?? null),
	);
	return [...present, ...absent];
};

/** Where the sorted column sits in the row arrays, or -1 when it is gone. */
export const sortColumnIndex = (
	columns: DataGridColumn[],
	sort: DataGridSort | null,
): number =>
	sort === null ? -1 : columns.findIndex((column) => column.id === sort.column);

/** The page's unit, shared by every surface so the counter and the menu never disagree. */
export const resultUnit = (
	statement: StatementResult,
): "rows" | "plan lines" => (isPlanText(statement) ? "plan lines" : "rows");

/** A stopped count always carries its `+`, so it never reads as a total. */
export const rowCountLabel = (statement: StatementResult): string => {
	if (statement.truncated) {
		return `${COUNT.format(statement.rowCount)}+ ${resultUnit(statement)}`;
	}
	if (statement.rowCount === 0) return "No rows";
	if (statement.rowCount === 1) return "1 row";
	return `${COUNT.format(statement.rowCount)} rows`;
};

/** The count being written, plus the cause in the badge's words when truncated. */
export const exportScopeLabel = (
	statement: StatementResult,
	exported: number,
): string => {
	const count = COUNT.format(exported);
	if (!statement.truncated) return `Export ${count} rows`;
	const scope = `Export ${count} ${resultUnit(statement)}`;
	if (statement.truncatedBy === "rows") return `${scope} (capped)`;
	if (statement.truncatedBy === "bytes")
		return `${scope} (${BYTE_BUDGET} budget)`;
	return `${scope} (incomplete)`;
};

/** A truncated statement gets one unit-free sentence, because the notice above already names the cause. */
export const gridEmptyMessage = (statement: StatementResult): string =>
	statement.truncated
		? "This statement was cut off before anything came through — the note above says what stopped it."
		: `This statement returned no ${resultUnit(statement)}.`;

/** Which limit stopped the statement, in that limit's units, so a byte budget never reads as a row cap. */
export const truncationBadge = (statement: StatementResult): string | null => {
	if (!statement.truncated) return null;
	if (statement.truncatedBy === "rows") {
		return `capped at ${statement.rowCount}`;
	}
	if (statement.truncatedBy === "bytes") return `${BYTE_BUDGET} budget`;
	// `truncatedBy` is optional for older connectors; guessing a cause would point at the wrong fix.
	return "incomplete";
};

/** Names the edit that answers each cause, and warns that a sorted partial page is not a top-N. */
export const truncationNotice = (
	statement: StatementResult,
	sorted: boolean,
): string | null => {
	if (!statement.truncated) return null;
	if (statement.truncatedBy === "rows") {
		const rows = COUNT.format(statement.rowCount);
		const capped = `Showing the first ${rows} rows — the console stops there. There are more rows than these; this is a cap, not the size of the result.`;
		if (!sorted) return capped;
		return `${capped} Sorting reorders only these ${rows} rows, not the whole result.`;
	}
	// Said of the page, because the byte budget doesn't stop at a row count.
	const page = sorted
		? " Sorting reorders only what is on this page, not the whole result."
		: "";
	if (statement.truncatedBy === "bytes") {
		if (!isPlanText(statement)) {
			return `Showing what fit the run's ${BYTE_BUDGET} budget — the console stops there. What came back was too large to carry, and a narrower projection — the widest column dropped — is what brings the rest back.${page}`;
		}
		// No line count: a budget already spent elsewhere can stop a plan at zero lines.
		const plan = `Showing the plan lines that fit the run's ${BYTE_BUDGET} budget — the plan stops there. The lines past them are gone, including the planning and execution times a plan ends with; asking for the plan without VERBOSE or BUFFERS is what shortens it.`;
		if (!sorted) return plan;
		return `${plan} Sorting reorders only the lines on this page, not the whole plan.`;
	}
	return `Showing what came back — the console stops there. This is not the size of the result; the rest of it is missing, and this answer does not say which limit stopped it.${page}`;
};

/** The first line with a word in it, minus its comment marker; also the tab's accessible name. */
export const statementSummary = (sql: string): string => {
	const line = sql.split("\n").find((candidate) => HAS_WORD.test(candidate));
	const collapsed = (line ?? "")
		.replace(COMMENT_MARKER, "")
		.trim()
		.replace(/\s+/g, " ");
	return collapsed.length > SUMMARY_LIMIT
		? `${collapsed.slice(0, SUMMARY_LIMIT - 1)}…`
		: collapsed;
};

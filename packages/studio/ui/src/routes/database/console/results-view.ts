import { QUERY_BYTES_MAX } from "../../../../../src/lanes/database/contract";
import type {
	CellValue,
	StatementResult,
} from "../../../../../src/lanes/database/contract";
import { scannerFor } from "../../../../../src/lanes/database/sql-scan";
import { isCellBytes, isStructuredCell } from "../../../components/cell-text";
import type {
	DataGridColumn,
	DataGridSort,
} from "../../../components/data-grid";
import { uniqueColumnNames } from "./columns";

const COUNT = new Intl.NumberFormat();

const SUMMARY_LIMIT = 80;

const HAS_WORD = /\w/;

const COMMENT_MARKER = /^\s*(?:--+|\/\*+|\*+)\s*/;

const BYTE_BUDGET = `${QUERY_BYTES_MAX / 1024 / 1024} MiB`;

const PLAN_TEXT_COLUMN = "QUERY PLAN";

const isPlanText = (statement: StatementResult): boolean =>
	statement.columns.length === 1 &&
	statement.columns[0] === PLAN_TEXT_COLUMN &&
	scannerFor("postgres").leadingKeyword(statement.sql) === "EXPLAIN";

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

const KIND_NUMBER = 0;
const KIND_BOOLEAN = 1;
const KIND_TEXT = 2;
const KIND_BYTES = 3;
const KIND_STRUCTURED = 4;

const NUMERIC_TEXT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

const isStringCell = (value: CellValue): value is string =>
	Object.prototype.toString.call(value) === "[object String]";

const isNumberCell = (value: CellValue): value is number =>
	Number.isFinite(value);

const kindOf = (value: CellValue): number => {
	if (Number.isFinite(value)) return KIND_NUMBER;
	if (isStringCell(value)) {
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

const digitAt = (
	text: string,
	start: number,
	point: number,
	at: number,
): number => {
	const index = start + at < point ? start + at : start + at + 1;
	return index < text.length ? text.charCodeAt(index) - ZERO_CODE : 0;
};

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

const EXPONENT = /^([+-]?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/;

const plainDecimal = (value: CellValue): string => {
	if (isStringCell(value)) return value;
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
	if (isNumberCell(left) && isNumberCell(right)) {
		return left - right;
	}
	return compareDecimalText(plainDecimal(left), plainDecimal(right));
};

export const compareCells = (left: CellValue, right: CellValue): number => {
	const leftKind = kindOf(left);
	const rightKind = kindOf(right);
	if (leftKind !== rightKind) return leftKind - rightKind;
	if (leftKind === KIND_NUMBER) return compareNumbers(left, right);
	if (leftKind === KIND_BOOLEAN) return Number(left) - Number(right);
	return textOf(left).localeCompare(textOf(right));
};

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

export const sortColumnIndex = (
	columns: DataGridColumn[],
	sort: DataGridSort | null,
): number =>
	sort === null ? -1 : columns.findIndex((column) => column.id === sort.column);

export const resultUnit = (
	statement: StatementResult,
): "rows" | "plan lines" => (isPlanText(statement) ? "plan lines" : "rows");

export const rowCountLabel = (statement: StatementResult): string => {
	if (statement.truncated) {
		return `${COUNT.format(statement.rowCount)}+ ${resultUnit(statement)}`;
	}
	if (statement.rowCount === 0) return "No rows";
	if (statement.rowCount === 1) return "1 row";
	return `${COUNT.format(statement.rowCount)} rows`;
};

export const exportedCountLabel = (
	statement: StatementResult,
	count: number,
): string => {
	if (isPlanText(statement)) {
		return count === 1 ? "1 plan line" : `${COUNT.format(count)} plan lines`;
	}
	return count === 1 ? "1 row" : `${COUNT.format(count)} rows`;
};

export const exportScopeLabel = (
	statement: StatementResult,
	exported: number,
): string => {
	const scope = `Export ${exportedCountLabel(statement, exported)}`;
	if (!statement.truncated) return scope;
	if (statement.truncatedBy === "rows") return `${scope} (capped)`;
	if (statement.truncatedBy === "bytes")
		return `${scope} (${BYTE_BUDGET} budget)`;
	return `${scope} (incomplete)`;
};

export const gridEmptyMessage = (statement: StatementResult): string =>
	statement.truncated
		? "This statement was cut off before anything came through — the note above says what stopped it."
		: `This statement returned no ${resultUnit(statement)}.`;

export const truncationBadge = (statement: StatementResult): string | null => {
	if (!statement.truncated) return null;
	if (statement.truncatedBy === "rows") {
		return `capped at ${statement.rowCount}`;
	}
	if (statement.truncatedBy === "bytes") return `${BYTE_BUDGET} budget`;
	return "incomplete";
};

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
	const page = sorted
		? " Sorting reorders only what is on this page, not the whole result."
		: "";
	if (statement.truncatedBy === "bytes") {
		if (!isPlanText(statement)) {
			return `Showing what fit the run's ${BYTE_BUDGET} budget — the console stops there. What came back was too large to carry, and a narrower projection — the widest column dropped — is what brings the rest back.${page}`;
		}
		const plan = `Showing the plan lines that fit the run's ${BYTE_BUDGET} budget — the plan stops there. The lines past them are gone, including the planning and execution times a plan ends with; asking for the plan without VERBOSE or BUFFERS is what shortens it.`;
		if (!sorted) return plan;
		return `${plan} Sorting reorders only the lines on this page, not the whole plan.`;
	}
	return `Showing what came back — the console stops there. This is not the size of the result; the rest of it is missing, and this answer does not say which limit stopped it.${page}`;
};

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

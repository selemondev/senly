/**
 * The pure half of the console's results panel: how an arbitrary statement's
 * columns become grid columns, how its rows sort in the client, and what the
 * row counter is allowed to claim.
 *
 * `ui/tests` has no DOM harness by choice, so every rule lives here and the
 * component beside it stays wiring.
 */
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

/** A tab's tooltip gets one line; past this it is cut with an ellipsis. */
const SUMMARY_LIMIT = 80;

/** A line with no word in it — a `/*` opener, a rule of dashes — says nothing. */
const HAS_WORD = /\w/;

/** The comment marker opening a line, dropped so the summary reads as words. */
const COMMENT_MARKER = /^\s*(?:--+|\/\*+|\*+)\s*/;

/**
 * The run's byte budget in the reader's units, read off the ledger's own
 * constant so the sentence cannot drift from the limit it explains.
 */
const BYTE_BUDGET = `${QUERY_BYTES_MAX / 1024 / 1024} MiB`;

/** The column postgres names a text-format plan's single column. */
const PLAN_TEXT_COLUMN = "QUERY PLAN";

/**
 * `explain` opening a statement, past the whitespace and comments one is
 * written with. The three branches begin with disjoint characters and the
 * block comment is the linear form, so a long statement that turns out not to
 * be an EXPLAIN is rejected in one pass rather than backtracked over.
 */
const LEADING_EXPLAIN =
	/^(?:\s|--[^\n]*|\/\*[^*]*\*+(?:[^/*][^*]*\*+)*\/)*explain\b/i;

/**
 * A text-format EXPLAIN, which the lane hands back as a rows statement of
 * postgres's own single `QUERY PLAN` column rather than as an error about a
 * shape the reader never asked for. It carries no row cap by decision — a
 * plan's length is set by the query, not by a table's contents — so the only
 * thing that can stop one is the byte budget, and what it lost are plan
 * lines and not rows. Both signals are required: a reader's own
 * `select 1 as "QUERY PLAN"` is a rows page, and a `format json` plan arrives
 * as `kind: "explain"` and never reaches this grid.
 */
const isPlanText = (statement: StatementResult): boolean =>
	statement.columns.length === 1 &&
	statement.columns[0] === PLAN_TEXT_COLUMN &&
	LEADING_EXPLAIN.test(statement.sql);

/**
 * The console has no schema metadata for an arbitrary statement: a join or an
 * expression has no `TableMeta` to look up. The wire carries only what the
 * driver's values prove — a timestamp column — so that column reformats its
 * instants as the explorer does, and every other column is `null`, which
 * prints the name alone.
 *
 * It deliberately does not borrow the explorer's `"unknown"`: there the
 * badge marks the rare column its snapshot is missing, so it carries
 * information. Here it would be on every column of every result, which is
 * how a reader learns to stop seeing it.
 *
 * The cost is the numeric alignment of numbers arriving as text, which reads
 * `dataType`; everything `CellValueView` decides from the value — NULL,
 * booleans, numbers, bytes, json — is unaffected, which is why a json cell
 * looks the same here as in the explorer.
 */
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

/**
 * Kind first, value second. One column of a result can hold a number, a
 * string and an object at once — a `union`, a `case`, a json field — and a
 * comparison across kinds has to be total or the sort is not a sort.
 */
const KIND_NUMBER = 0;
const KIND_BOOLEAN = 1;
const KIND_TEXT = 2;
const KIND_BYTES = 3;
const KIND_STRUCTURED = 4;

/**
 * What a number is allowed to look like when it arrives as text. The driver
 * hands `bigint`, `numeric` and `money` over as strings, so every `count(*)`
 * and most id columns reach this comparator as text — and as text `100` sorts
 * between `10` and `2`.
 *
 * The shape stays narrow, because every widening is a guess:
 *  - No exponent. `numeric` and `int8` never print one, so `1e5` in a column
 *    of text is far more likely a part number than a hundred thousand.
 *  - No `NaN`/`Infinity`. `encodeCell` spells a non-finite float8 as text
 *    because JSON has no form for it, and neither value has a place in a
 *    numeric order. Left as text they sort after every number, which is where
 *    postgres puts NaN too.
 *  - No grouping or currency. `money` reads `$4.00` or `4,00 €` depending on
 *    `lc_monetary`, and `1,234` is one thousand in en_US and barely more than
 *    one in de_DE. Guessing wrong misorders silently, which is the defect
 *    this is here to fix.
 *  - No surrounding space. `char(n)` pads, and `"42 "` and `"42"` are
 *    distinct values that should not collapse into one key.
 */
const NUMERIC_TEXT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

const kindOf = (value: CellValue): number => {
	if (Number.isFinite(value)) return KIND_NUMBER;
	// A numeric string joins the number's partition rather than getting one
	// of its own: a json column holding `1`, `"2"` and `3` would otherwise
	// sort as `1, 3, "2"`.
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

/**
 * The `at`-th significant digit, counted from `start` and stepping over the
 * decimal point. Past the end it reads 0, which is how the shorter fraction
 * pads: `2.5` and `2.50` are one value.
 */
const digitAt = (
	text: string,
	start: number,
	point: number,
	at: number,
): number => {
	const index = start + at < point ? start + at : start + at + 1;
	return index < text.length ? text.charCodeAt(index) - ZERO_CODE : 0;
};

/**
 * Magnitudes of two plain decimals, compared exactly: integer length first
 * (past the sign and any leading zeros), then digit by digit. `Number()` is
 * deliberately not used — an `int8` id past 2^53 rounds, so
 * `9007199254740993` and `9007199254740992` would compare equal and two
 * distinct ids would sort as one. That is the same class of wrongness as
 * sorting them as text, and the digit walk costs nothing a sort notices.
 */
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

/**
 * A cell of the number kind as plain decimal text. A double's shortest
 * round-trip form is unique per double and lands inside that double's
 * rounding interval, so expanding it preserves the order doubles have.
 */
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
	// Two doubles are already exact against each other; only a text side is
	// worth the digit walk.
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

/**
 * The console's page is the whole result the client has — capped, and the cap
 * is stated beside it — so sorting it here is truthful rather than a guess at
 * what the database would have returned. NULL sorts last in both directions:
 * it is absence, not the smallest value. `Array.prototype.sort` is stable, so
 * equal keys keep the order the database chose.
 */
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

/**
 * What this statement's page is counted in. A text-format plan lost plan
 * lines, not rows, and every surface that names the unit reads it from here:
 * a counter that says plan lines beside a menu that says rows is two answers
 * to one question.
 */
export const resultUnit = (
	statement: StatementResult,
): "rows" | "plan lines" => (isPlanText(statement) ? "plan lines" : "rows");

/**
 * What the counter is allowed to say. A stopped count never appears without
 * its `+` — the result is larger than the number, whichever limit stopped it
 * — and there is no branch here that can print one as a total. A stopped text
 * plan counts plan lines, because plan lines are what it lost.
 */
export const rowCountLabel = (statement: StatementResult): string => {
	if (statement.truncated) {
		return `${COUNT.format(statement.rowCount)}+ ${resultUnit(statement)}`;
	}
	if (statement.rowCount === 0) return "No rows";
	if (statement.rowCount === 1) return "1 row";
	return `${COUNT.format(statement.rowCount)} rows`;
};

/**
 * The export menu's label: what the file will hold, and whether it is the
 * whole result. The count is the file's own — the rows being written, which
 * is the one number a reader about to download is asking about — so it is
 * printed plain, and the cause after it borrows {@link truncationBadge}'s
 * words rather than inventing a second set. A menu reading "(capped)" over a
 * bar reading "8 MiB budget" names the one edit that cannot help.
 */
export const exportScopeLabel = (
	statement: StatementResult,
	exported: number,
): string => {
	const count = COUNT.format(exported);
	// A whole result needs no qualifier, and its unit stays `rows`: the file
	// is the result, which is the only thing the label has to say.
	if (!statement.truncated) return `Export ${count} rows`;
	const scope = `Export ${count} ${resultUnit(statement)}`;
	if (statement.truncatedBy === "rows") return `${scope} (capped)`;
	if (statement.truncatedBy === "bytes")
		return `${scope} (${BYTE_BUDGET} budget)`;
	return `${scope} (incomplete)`;
};

/**
 * The grid body's line when there is no row to draw. Four cases reach it and
 * two sentences answer them: a stopped statement is not an empty result, and
 * the notice sitting directly above the grid already names the cause and the
 * edit, so all three truncation causes share one sentence that repeats
 * neither. That sentence names no unit either, which is what keeps it true of
 * a plan a spent budget stopped at no lines at all.
 */
export const gridEmptyMessage = (statement: StatementResult): string =>
	statement.truncated
		? "This statement was cut off before anything came through — the note above says what stopped it."
		: `This statement returned no ${resultUnit(statement)}.`;

/**
 * The badge beside the counter: which limit stopped the statement, in the
 * units that limit is set in. The row cap's number is the count itself; the
 * byte budget's is not, and printing the count beside a size limit is how one
 * ends up read as a row cap.
 */
export const truncationBadge = (statement: StatementResult): string | null => {
	if (!statement.truncated) return null;
	if (statement.truncatedBy === "rows") {
		return `capped at ${statement.rowCount}`;
	}
	if (statement.truncatedBy === "bytes") return `${BYTE_BUDGET} budget`;
	// `truncatedBy` is optional, so a connector from another release can send
	// the bit without the cause. Naming one here would be a guess, and the
	// wrong guess sends the reader to the one edit that cannot help.
	return "incomplete";
};

/**
 * The sentence beside a stopped result. Each cause gets the edit that answers
 * it — a smaller limit against the row cap, a narrower projection against the
 * byte budget — because a sentence naming the other one costs the reader the
 * same query twice. The sorted half exists because a sorted partial page looks
 * exactly like a top-N and is not one: the client only has what the limit let
 * through.
 */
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
	// Said of the page rather than of a row count: the budget stops a
	// statement at the bytes it spent, which is not a number of rows.
	const page = sorted
		? " Sorting reorders only what is on this page, not the whole result."
		: "";
	if (statement.truncatedBy === "bytes") {
		if (!isPlanText(statement)) {
			return `Showing what fit the run's ${BYTE_BUDGET} budget — the console stops there. What came back was too large to carry, and a narrower projection — the widest column dropped — is what brings the rest back.${page}`;
		}
		// Counting the lines is left to the counter beside it: a budget the
		// run had already spent elsewhere stops a plan at no lines at all,
		// and "the 0 plan lines that fit" is not a sentence.
		const plan = `Showing the plan lines that fit the run's ${BYTE_BUDGET} budget — the plan stops there. The lines past them are gone, including the planning and execution times a plan ends with; asking for the plan without VERBOSE or BUFFERS is what shortens it.`;
		if (!sorted) return plan;
		return `${plan} Sorting reorders only the lines on this page, not the whole plan.`;
	}
	return `Showing what came back — the console stops there. This is not the size of the result; the rest of it is missing, and this answer does not say which limit stopped it.${page}`;
};

/**
 * One readable line of a statement, for a tab's tooltip and — since the tab
 * itself is a bare ordinal — for its accessible name, which is why a line of
 * punctuation is not good enough. A statement's first line is often a comment
 * opener (`/*`) or a rule of dashes, neither of which says anything, so the
 * first line carrying an actual word wins and its leading comment marker is
 * dropped: a developer's own `-- rebuild the rollup` is a better summary of
 * the statement than its `select` is, and it should read as words rather than
 * as punctuation.
 */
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

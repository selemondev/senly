/**
 * The pure half of the console's results panel: how an arbitrary statement's
 * columns become grid columns, how its rows sort in the client, and what the
 * row counter is allowed to claim.
 *
 * `ui/tests` has no DOM harness by choice, so every rule lives here and the
 * component beside it stays wiring.
 */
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
 * The console has no schema metadata for an arbitrary statement: the wire
 * carries `columns: string[]` and nothing else, because a join or an
 * expression has no `TableMeta` to look up. `"unknown"` is the same fallback
 * the explorer uses for a column missing from its snapshot
 * (routes/database/table.tsx:130), so `compactType` and `CellValueView`
 * already handle it. The cost is the timestamp reformat and the numeric
 * alignment, both of which read `dataType`; everything `CellValueView`
 * decides from the value — NULL, booleans, numbers, bytes, json — is
 * unaffected, which is why a json cell looks the same here as in the explorer.
 */
export const consoleGridColumns = (columns: string[]): DataGridColumn[] =>
	uniqueColumnNames(columns).map((name) => ({
		id: name,
		header: name,
		dataType: "unknown",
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

const kindOf = (value: CellValue): number => {
	if (Number.isFinite(value)) return KIND_NUMBER;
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

/** NULL never reaches here: `sortRows` partitions it out first. */
export const compareCells = (left: CellValue, right: CellValue): number => {
	const leftKind = kindOf(left);
	const rightKind = kindOf(right);
	if (leftKind !== rightKind) return leftKind - rightKind;
	if (leftKind === KIND_NUMBER || leftKind === KIND_BOOLEAN) {
		return Number(left) - Number(right);
	}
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
 * What the counter is allowed to say. `truncated` means the row cap bit — not
 * that the result is that size — so a capped count never appears without its
 * `+`, and there is no branch here that can print one.
 */
export const rowCountLabel = (statement: StatementResult): string => {
	if (statement.truncated) return `${COUNT.format(statement.rowCount)}+ rows`;
	if (statement.rowCount === 0) return "No rows";
	if (statement.rowCount === 1) return "1 row";
	return `${COUNT.format(statement.rowCount)} rows`;
};

/**
 * The sentence beside a capped result. The second half exists because a
 * sorted capped page looks exactly like a top-N and is not one: the client
 * only has the rows the cap let through.
 */
export const truncationNotice = (
	statement: StatementResult,
	sorted: boolean,
): string | null => {
	if (!statement.truncated) return null;
	const rows = COUNT.format(statement.rowCount);
	const capped = `Showing the first ${rows} rows — the console stops there. There are more rows than these; this is a cap, not the size of the result.`;
	if (!sorted) return capped;
	return `${capped} Sorting reorders only these ${rows} rows, not the whole result.`;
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

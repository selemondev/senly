import { describe, expect, it } from "vitest";

import type {
	CellValue,
	StatementResult,
} from "../../src/lanes/database/contract";
import {
	consoleGridColumns,
	exportScopeLabel,
	gridEmptyMessage,
	rowCountLabel,
	sortColumnIndex,
	sortRows,
	statementSummary,
	truncationNotice,
} from "../src/routes/database/console/results-view";

const statement = (patch: Partial<StatementResult>): StatementResult => ({
	index: 0,
	startLine: 1,
	endLine: 1,
	sql: "select 1",
	kind: "rows",
	columns: ["one"],
	rows: [[1]],
	rowCount: 1,
	truncated: false,
	tookMs: 3.5,
	...patch,
	columnTypes:
		patch.columnTypes ?? (patch.columns ?? ["one"]).map(() => null),
});

const untyped = (columns: string[]): (string | null)[] =>
	columns.map(() => null);

describe("uniqueColumnNames, through the grid columns it feeds", () => {
	it("numbers a repeated column so one drag resizes one column", () => {
		// A join returns two `id`s; the grid keys sizing by `column.id`.
		expect(
			consoleGridColumns(
				["id", "email", "id"],
				untyped(["id", "email", "id"]),
			).map((column) => column.id),
		).toEqual(["id", "email", "id#2"]);
	});

	it("steps over a suffix the statement already used", () => {
		expect(
			consoleGridColumns(
				["id", "id#2", "id"],
				untyped(["id", "id#2", "id"]),
			).map((column) => column.id),
		).toEqual(["id", "id#2", "id#3"]);
	});

	it("keeps the header the reader's own name, suffix and all", () => {
		const columns = consoleGridColumns(
			["total", "total"],
			untyped(["total", "total"]),
		);
		expect(columns.map((column) => column.header)).toEqual([
			"total",
			"total#2",
		]);
	});
});

describe("consoleGridColumns", () => {
	it("types only the columns the run proved, and says so with null elsewhere", () => {
		// `null` and `"unknown"` are different facts: the console has no type
		// for a column its values did not prove, while the explorer's
		// `"unknown"` (routes/database/table.tsx) marks the rare column its
		// snapshot is missing and still earns a badge. Only `null` suppresses
		// one.
		expect(
			consoleGridColumns(
				["region", "at"],
				[null, "timestamp with time zone"],
			),
		).toEqual([
			{
				id: "region",
				header: "region",
				dataType: null,
				isPrimaryKey: false,
				nullable: true,
				foreignKey: null,
			},
			{
				id: "at",
				header: "at",
				dataType: "timestamp with time zone",
				isPrimaryKey: false,
				nullable: true,
				foreignKey: null,
			},
		]);
	});
});

describe("sortRows", () => {
	const rows: CellValue[][] = [
		[10, "b"],
		[2, "a"],
		[null, "c"],
		[33, "a"],
	];

	it("sorts a column of JS numbers by value, not by digit order", () => {
		expect(sortRows(rows, 0, "asc").map((row) => row[0])).toEqual([
			2,
			10,
			33,
			null,
		]);
	});

	it("sorts numeric strings, the shape count(*) and int8 arrive in", () => {
		// bigint, numeric and money cross the wire as text, and as text
		// `100` falls between `10` and `2`.
		const counts: CellValue[][] = [["10"], ["2"], ["9"], ["100"]];
		expect(sortRows(counts, 0, "asc").map((row) => row[0])).toEqual([
			"2",
			"9",
			"10",
			"100",
		]);
	});

	it("keeps two int8 ids either side of 2^53 apart", () => {
		// `Number("9007199254740993")` is 9007199254740992, so a comparator
		// built on it reports two distinct ids as one value.
		const ids: CellValue[][] = [
			["9007199254740993"],
			["9007199254740992"],
			["9007199254740994"],
		];
		expect(sortRows(ids, 0, "asc").map((row) => row[0])).toEqual([
			"9007199254740992",
			"9007199254740993",
			"9007199254740994",
		]);
	});

	it("orders signed and fractional text the way the values order", () => {
		const amounts: CellValue[][] = [["-2"], ["-10"], ["1.5"], ["0.5"], ["+7"]];
		expect(sortRows(amounts, 0, "asc").map((row) => row[0])).toEqual([
			"-10",
			"-2",
			"0.5",
			"1.5",
			"+7",
		]);
	});

	it("gives a numeric string and a number one partition", () => {
		// A json column holds `1` in one row and `"2"` in the next; two
		// partitions would sort those as `1, 3, "2"`.
		const mixed: CellValue[][] = [[1], ["2"], [3], ["-0.5"]];
		expect(sortRows(mixed, 0, "asc").map((row) => row[0])).toEqual([
			"-0.5",
			1,
			"2",
			3,
		]);
	});

	it("reads one value's spellings as equal and leaves their order", () => {
		// `2`, `"2.0"` and `"02"` are the same number; a stable sort then
		// keeps the order the database chose.
		const spellings: CellValue[][] = [["2.0"], [2], ["02"], [1]];
		expect(sortRows(spellings, 0, "asc").map((row) => row[0])).toEqual([
			1,
			"2.0",
			2,
			"02",
		]);
	});

	it("leaves text a plain decimal cannot explain in the text kind", () => {
		// Reading `1e5` as a hundred thousand or `$4.00` as four is a guess:
		// numeric never prints an exponent, and money's symbol and
		// separators follow lc_monetary. `NaN` is how encodeCell spells a
		// non-finite float8, and it has no place in a numeric order.
		const loose: CellValue[][] = [["1e5"], [5], ["20"], ["$4.00"], ["NaN"]];
		const sorted = sortRows(loose, 0, "asc").map((row) => row[0]);
		// The three land behind every number, in the text kind, where their
		// order is the collator's business and not this module's claim.
		expect(sorted.slice(0, 2)).toEqual([5, "20"]);
		expect([...sorted.slice(2)].sort()).toEqual(["$4.00", "1e5", "NaN"]);
	});

	it("keeps NULL last in both directions, because absence is not a value", () => {
		expect(sortRows(rows, 0, "desc").map((row) => row[0])).toEqual([
			33,
			10,
			2,
			null,
		]);
	});

	it("keeps the database's order for equal keys", () => {
		// `[2, "a"]` came back before `[33, "a"]`, and a stable sort on the
		// text column must not reorder them.
		expect(sortRows(rows, 1, "asc").map((row) => row[0])).toEqual([
			2,
			33,
			10,
			null,
		]);
	});

	it("orders a mixed column by kind before value, so the sort is total", () => {
		// A `union` or a json field can put a number, a string and an object
		// in one column; comparing them has to be deterministic.
		const mixed: CellValue[][] = [
			[{ a: 1 }],
			["text"],
			[7],
			[true],
			[{ $bytes: "AQI=", length: 2 }],
		];
		expect(sortRows(mixed, 0, "asc")).toEqual([
			[7],
			[true],
			["text"],
			[{ $bytes: "AQI=", length: 2 }],
			[{ a: 1 }],
		]);
	});
});

describe("sortColumnIndex", () => {
	it("finds the sorted column and reports -1 for one this result lacks", () => {
		const columns = consoleGridColumns(
			["id", "email"],
			untyped(["id", "email"]),
		);
		expect(
			sortColumnIndex(columns, { column: "email", direction: "asc" }),
		).toBe(1);
		expect(sortColumnIndex(columns, { column: "gone", direction: "asc" })).toBe(
			-1,
		);
		expect(sortColumnIndex(columns, null)).toBe(-1);
	});
});

describe("rowCountLabel", () => {
	it("counts rows, singular and plural, and names the empty case", () => {
		expect(rowCountLabel(statement({ rowCount: 0, rows: [] }))).toBe("No rows");
		expect(rowCountLabel(statement({ rowCount: 1 }))).toBe("1 row");
		expect(rowCountLabel(statement({ rowCount: 1204 }))).toBe("1,204 rows");
	});

	it("never prints a capped count as a plain total", () => {
		// The cap bit; 500 is where the console stopped reading, not the size
		// of the result, and the label may not claim otherwise.
		expect(
			rowCountLabel(
				statement({ rowCount: 500, truncated: true, truncatedBy: "rows" }),
			),
		).toBe("500+ rows");
	});
});

/** A text-format EXPLAIN as the lane hands one back: rows of `QUERY PLAN`. */
const planText = (patch: Partial<StatementResult>): StatementResult =>
	statement({
		sql: "explain analyze select * from customers",
		columns: ["QUERY PLAN"],
		...patch,
	});

describe("exportScopeLabel", () => {
	it("names the file's own count and nothing else when the result is whole", () => {
		expect(exportScopeLabel(statement({ rowCount: 12 }), 12)).toBe(
			"Export 12 rows",
		);
	});

	it("calls the row cap capped, which is what it is", () => {
		expect(
			exportScopeLabel(
				statement({ rowCount: 500, truncated: true, truncatedBy: "rows" }),
				500,
			),
		).toBe("Export 500 rows (capped)");
	});

	// The label sits one click from a bar reading "8 MiB budget"; a cap is
	// the one cause a byte-stopped result was not stopped by.
	it("names the budget, not a cap, for a byte-stopped result", () => {
		expect(
			exportScopeLabel(
				statement({ rowCount: 8, truncated: true, truncatedBy: "bytes" }),
				8,
			),
		).toBe("Export 8 rows (8 MiB budget)");
	});

	it("counts a stopped plan in plan lines, down to none of them", () => {
		const label = exportScopeLabel(
			planText({
				rowCount: 0,
				rows: [],
				truncated: true,
				truncatedBy: "bytes",
			}),
			0,
		);
		expect(label).toBe("Export 0 plan lines (8 MiB budget)");
		expect(label).not.toContain("row");
	});

	it("prescribes nothing when the answer carried no cause", () => {
		expect(
			exportScopeLabel(statement({ rowCount: 20, truncated: true }), 20),
		).toBe("Export 20 rows (incomplete)");
	});
});

describe("gridEmptyMessage", () => {
	it("reads an empty result as an empty result", () => {
		expect(gridEmptyMessage(statement({ rowCount: 0, rows: [] }))).toBe(
			"This statement returned no rows.",
		);
	});

	// Nothing came back because the statement was stopped, which is a
	// different fact from a query that matched nothing — and the notice
	// directly above the grid is where the cause is already spelled out.
	it("does not call a stopped statement an empty one, whatever stopped it", () => {
		for (const stopped of [
			statement({
				rowCount: 0,
				rows: [],
				truncated: true,
				truncatedBy: "rows",
			}),
			statement({
				rowCount: 0,
				rows: [],
				truncated: true,
				truncatedBy: "bytes",
			}),
			statement({ rowCount: 0, rows: [], truncated: true }),
		]) {
			const message = gridEmptyMessage(stopped);
			expect(message).toContain("cut off before anything came through");
			expect(message).not.toContain("returned no");
		}
	});

	it("keeps row vocabulary off a plan the budget stopped", () => {
		expect(
			gridEmptyMessage(
				planText({
					rowCount: 0,
					rows: [],
					truncated: true,
					truncatedBy: "bytes",
				}),
			),
		).not.toContain("row");
	});
});

describe("truncationNotice", () => {
	it("says nothing when the result is whole", () => {
		expect(truncationNotice(statement({ rowCount: 12 }), false)).toBeNull();
	});

	it("says the number is a cap, not a size", () => {
		const notice = truncationNotice(
			statement({ rowCount: 500, truncated: true, truncatedBy: "rows" }),
			false,
		);
		expect(notice).toContain("first 500 rows");
		expect(notice).toContain("a cap, not the size of the result");
	});

	it("warns that a client sort only reorders the rows it has", () => {
		const notice = truncationNotice(
			statement({ rowCount: 500, truncated: true, truncatedBy: "rows" }),
			true,
		);
		expect(notice).toContain("reorders only these 500 rows");
	});

	// The warning is about the page, not about a row count: the budget stops a
	// statement at the bytes it spent, and naming rows here is what makes a
	// size limit read as a row cap.
	it("warns about a sorted page the budget stopped without counting rows", () => {
		const notice = truncationNotice(
			statement({ rowCount: 20, truncated: true, truncatedBy: "bytes" }),
			true,
		);
		expect(notice).toContain("reorders only what is on this page");
		expect(notice).not.toContain("20 rows");
	});
});

describe("statementSummary", () => {
	it("reduces a statement to one line of readable text", () => {
		expect(
			statementSummary("  select *\n  from customers\n  where id = 1 "),
		).toBe("select *");
	});

	it("truncates a line too long for a tab's tooltip", () => {
		const summary = statementSummary(`select ${"column_name, ".repeat(20)}1`);
		expect(summary).toHaveLength(80);
		expect(summary.endsWith("…")).toBe(true);
	});

	it("prefers the developer's own words over the punctuation around them", () => {
		// The summary is the tab's accessible name, and the tab itself is a
		// bare ordinal, so a label of `--` would leave a screen reader with
		// nothing. A comment naming the statement is a better summary than
		// its `select` is; it just has to read as words.
		expect(statementSummary("-- rebuild the rollup\nselect 1")).toBe(
			"rebuild the rollup",
		);
	});

	it("steps over a line that is only comment punctuation", () => {
		expect(statementSummary("/*\n * rebuild the rollup\n */\nselect 1")).toBe(
			"rebuild the rollup",
		);
		expect(statementSummary("-----------\nselect 1")).toBe("select 1");
	});
});

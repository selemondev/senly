import { describe, expect, it } from "vitest";

import type {
	CellValue,
	StatementResult,
} from "../../src/lanes/database/contract";
import {
	consoleGridColumns,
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
});

describe("uniqueColumnNames, through the grid columns it feeds", () => {
	it("numbers a repeated column so one drag resizes one column", () => {
		// A join returns two `id`s; the grid keys sizing by `column.id`.
		expect(
			consoleGridColumns(["id", "email", "id"]).map((column) => column.id),
		).toEqual(["id", "email", "id#2"]);
	});

	it("steps over a suffix the statement already used", () => {
		expect(
			consoleGridColumns(["id", "id#2", "id"]).map((column) => column.id),
		).toEqual(["id", "id#2", "id#3"]);
	});

	it("keeps the header the reader's own name, suffix and all", () => {
		const columns = consoleGridColumns(["total", "total"]);
		expect(columns.map((column) => column.header)).toEqual([
			"total",
			"total#2",
		]);
	});
});

describe("consoleGridColumns", () => {
	it("has no type metadata to give and says unknown rather than guessing", () => {
		// `unknown` is the explorer's own fallback for a column its snapshot
		// is missing (routes/database/table.tsx:130), so nothing new is
		// invented for the console.
		expect(consoleGridColumns(["region"])).toEqual([
			{
				id: "region",
				header: "region",
				dataType: "unknown",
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

	it("sorts numbers numerically rather than as text", () => {
		expect(sortRows(rows, 0, "asc").map((row) => row[0])).toEqual([
			2,
			10,
			33,
			null,
		]);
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
		const columns = consoleGridColumns(["id", "email"]);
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
		expect(rowCountLabel(statement({ rowCount: 500, truncated: true }))).toBe(
			"500+ rows",
		);
	});
});

describe("truncationNotice", () => {
	it("says nothing when the result is whole", () => {
		expect(truncationNotice(statement({ rowCount: 12 }), false)).toBeNull();
	});

	it("says the number is a cap, not a size", () => {
		const notice = truncationNotice(
			statement({ rowCount: 500, truncated: true }),
			false,
		);
		expect(notice).toContain("first 500 rows");
		expect(notice).toContain("a cap, not the size of the result");
	});

	it("warns that a client sort only reorders the rows it has", () => {
		const notice = truncationNotice(
			statement({ rowCount: 500, truncated: true }),
			true,
		);
		expect(notice).toContain("reorders only these 500 rows");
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

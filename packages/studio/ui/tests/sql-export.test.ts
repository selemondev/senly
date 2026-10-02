import { describe, expect, it } from "vitest";

import type { CellValue } from "../../src/lanes/database/contract";
import { uniqueColumnNames } from "../src/routes/database/console/columns";
import {
	bytesToHexLiteral,
	exportFilename,
	toCsv,
	toJson,
	toTsv,
} from "../src/routes/database/console/export";
import type { ExportSource } from "../src/routes/database/console/export";

/** One row per hard case, so every assertion below names its own value. */
const SOURCE: ExportSource = {
	columns: ["id", "note", "payload", "blob", "created_at"],
	rows: [
		[1, "plain", null, null, "2026-09-01 09:00:00+00"],
		[
			2,
			"has, comma",
			{ a: "x,y", b: [1, null] },
			{ $bytes: "SGVsbG8=", length: 5 },
			"2026-09-01T09:00:00.000Z",
		],
		[3, 'say "hi"', null, null, "2026-09-01 09:00:01+00"],
		[4, "line\nbreak\ttab", null, null, "2026-09-01 09:00:02+00"],
		[5, "", true, null, "2026-09-01 09:00:03+00"],
	],
};

const csvLines = (source: ExportSource): string[] =>
	toCsv(source).split("\r\n");
const tsvLines = (source: ExportSource): string[] => toTsv(source).split("\n");

describe("toCsv", () => {
	it("quotes a value carrying the delimiter and doubles an embedded quote", () => {
		const lines = csvLines(SOURCE);
		expect(lines[0]).toBe("id,note,payload,blob,created_at");
		expect(lines[2]).toContain('"has, comma"');
		expect(lines[3]).toContain('"say ""hi"""');
	});

	it("keeps an embedded newline inside the quotes rather than breaking the row", () => {
		// RFC 4180 lets a quoted field span lines, so the value survives intact.
		expect(toCsv(SOURCE)).toContain('"line\nbreak\ttab"');
	});

	it("writes NULL as an absent field and the empty string as a quoted one", () => {
		// CSV can't tell NULL from empty without a convention; this is postgres' own, so COPY restores both.
		const lines = csvLines(SOURCE);
		expect(lines[1]).toBe("1,plain,,,2026-09-01 09:00:00+00");
		expect(lines[5]).toBe('5,"",true,,2026-09-01 09:00:03+00');
	});

	it("writes a bytea cell as the hex literal postgres itself prints", () => {
		expect(csvLines(SOURCE)[2]).toContain("\\x48656c6c6f");
	});

	it("writes nested json as one compact field", () => {
		expect(csvLines(SOURCE)[2]).toContain('"{""a"":""x,y"",""b"":[1,null]}"');
	});

	it("passes a timestamp through exactly as the database sent it", () => {
		// The console doesn't know the column's type, so a file keeps the timestamp as sent.
		expect(csvLines(SOURCE)[1]?.endsWith("2026-09-01 09:00:00+00")).toBe(true);
		expect(csvLines(SOURCE)[2]?.endsWith("2026-09-01T09:00:00.000Z")).toBe(
			true,
		);
	});

	it("still writes the header when the statement returned no rows", () => {
		expect(toCsv({ columns: ["id", "email"], rows: [] })).toBe("id,email\r\n");
	});
});

describe("toTsv", () => {
	it("escapes the delimiter, the newline and the backslash instead of quoting", () => {
		const lines = tsvLines(SOURCE);
		expect(lines[4]).toBe(
			"4\tline\\nbreak\\ttab\t\\N\t\\N\t2026-09-01 09:00:02+00",
		);
		// No quoting rule at all: a quote is just a character here.
		expect(lines[3]).toBe('3\tsay "hi"\t\\N\t\\N\t2026-09-01 09:00:01+00');
	});

	it("distinguishes NULL from the empty string", () => {
		const lines = tsvLines(SOURCE);
		expect(lines[1]?.split("\t")[2]).toBe("\\N");
		expect(lines[5]?.split("\t")[1]).toBe("");
	});

	it("escapes the backslash of a bytea literal so the value round-trips", () => {
		expect(tsvLines(SOURCE)[2]?.split("\t")[3]).toBe("\\\\x48656c6c6f");
	});
});

describe("toJson", () => {
	it("keeps null, the empty string and the bytes envelope intact", () => {
		// JSON is the lossless format for when the NULL/empty distinction matters.
		const parsed: CellValue = JSON.parse(toJson(SOURCE));
		expect(parsed).toMatchObject([
			{ id: 1, note: "plain", payload: null, blob: null },
			{ blob: { $bytes: "SGVsbG8=", length: 5 } },
			{},
			{},
			{ note: "", payload: true },
		]);
	});

	it("numbers a duplicated column so no value is lost to a key collision", () => {
		expect(
			JSON.parse(
				toJson({
					columns: ["id", "id"],
					rows: [[1, 2]],
				}),
			),
		).toEqual([{ id: 1, "id#2": 2 }]);
	});

	it("keeps the value of a column named __proto__", () => {
		// `__proto__` is a legal column name, and a plain object's inherited setter would drop its value.
		const [record] = JSON.parse(
			toJson({ columns: ["id", "__proto__"], rows: [[5, 7]] }),
		);
		expect(Object.keys(record)).toEqual(["id", "__proto__"]);
		expect(Object.values(record)).toEqual([5, 7]);
	});
});

describe("uniqueColumnNames", () => {
	it("numbers a repeated __proto__ the way it numbers any other repeat", () => {
		// A plain object's inherited `__proto__` would report the first one as unseen and yield two identical names.
		expect(uniqueColumnNames(["__proto__", "__proto__"])).toEqual([
			"__proto__",
			"__proto__#2",
		]);
	});
});

describe("bytesToHexLiteral", () => {
	it("writes back a payload it cannot decode rather than losing the file", () => {
		// One unreadable cell must not cost the reader every other row.
		expect(bytesToHexLiteral("SGVsbG8=")).toBe("\\x48656c6c6f");
		expect(bytesToHexLiteral("!!!")).toBe("!!!");
	});
});

describe("exportFilename", () => {
	it("names the file after the instant it was exported", () => {
		expect(exportFilename("csv", new Date("2026-09-13T09:14:22.512Z"))).toBe(
			"senly-query-2026-09-13T09-14-22.csv",
		);
	});
});

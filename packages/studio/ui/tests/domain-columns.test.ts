import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CALLBACK_TABLE_COLUMNS } from "../src/components/callback-columns";
import {
	cellClassName,
	columnAlign,
	columnsParam,
	headerClassName,
	resolveColumns,
	skeletonRowCount,
	visibleColumnIds,
} from "../src/components/domain-columns";
import type { DomainColumn } from "../src/components/domain-columns";

it("reports HTTP status and handling independently of provider-specific codes", () => {
	const callback = {
		id: "pcb_test",
		provider: "OTHER",
		kind: "charge",
		outcome: "processed" as const,
		outcomeCode: null,
		providerCode: "00",
		resultDescription: null,
		amount: null,
		currency: "USD",
		providerReference: null,
		paymentIntentId: null,
		createdAt: "2026-01-01T00:00:00Z",
		phone: null,
		receiptNumber: null,
		httpStatus: 200,
		durationMs: null,
		object: null,
	};
	const render = (providerCode: string, httpStatus: number) =>
		CALLBACK_TABLE_COLUMNS.filter((column) =>
			["outcome", "handled", "providerCode", "response"].includes(column.id),
		)
			.map((column) =>
				renderToStaticMarkup(
					column.cell({ ...callback, providerCode, httpStatus }),
				),
			)
			.join(" ");
	const processed = render("00", 200);
	expect(processed).toContain("Processed");
	expect(processed).toContain("00");
	expect(processed).toContain("200");
	expect(processed).not.toMatch(/Rejected|Failed/);
	const rejected = render("0", 500);
	expect(rejected).toContain("500");
	expect(rejected).not.toMatch(/Accepted|Success/);
});

const column = (
	id: string,
	extra: Partial<DomainColumn<unknown>> = {},
): DomainColumn<unknown> => ({
	id,
	header: id,
	kind: "text",
	priority: 1,
	cell: () => null,
	...extra,
});

const COLUMNS = [
	column("id"),
	column("name", { required: true }),
	column("email"),
	column("metadata", { hiddenByDefault: true }),
];

describe("column visibility", () => {
	it("hides hiddenByDefault columns until the URL lists them", () => {
		expect(visibleColumnIds(COLUMNS, undefined)).toEqual([
			"id",
			"name",
			"email",
		]);
		expect(visibleColumnIds(COLUMNS, "id,name,metadata")).toEqual([
			"id",
			"name",
			"metadata",
		]);
	});
	it("keeps required columns and ignores unknown ids", () => {
		expect(visibleColumnIds(COLUMNS, "email")).toEqual(["name", "email"]);
		expect(visibleColumnIds(COLUMNS, "nope")).toEqual(["id", "name", "email"]);
		expect(resolveColumns(COLUMNS, "email").map((c) => c.id)).toEqual([
			"name",
			"email",
		]);
	});
	it("writes no param when the choice equals the defaults", () => {
		expect(columnsParam(COLUMNS, new Set(["id", "name", "email"]))).toBe(
			undefined,
		);
		expect(columnsParam(COLUMNS, new Set(["id", "metadata"]))).toBe(
			"id,name,metadata",
		);
	});
});

describe("columnAlign", () => {
	it("puts money and counts on the trailing edge, everything else leading", () => {
		expect(columnAlign("money")).toBe("end");
		expect(columnAlign("count")).toBe("end");
		for (const kind of ["id", "text", "status", "date", "datetime"] as const) {
			expect(columnAlign(kind)).toBe("start");
		}
	});
});

describe("cellClassName", () => {
	it("derives the kind's class and keeps the column's own", () => {
		expect(cellClassName({ kind: "money" })).toBe("domain-cell--amount");
		expect(cellClassName({ kind: "id", className: "domain-cell--muted" })).toBe(
			"domain-cell--mono domain-cell--muted",
		);
		expect(cellClassName({ kind: "datetime" })).toBe("domain-cell--time");
		expect(cellClassName({ kind: "text" })).toBeUndefined();
	});
});

describe("headerClassName", () => {
	it("aligns numeric headers to the trailing edge and styles no header like its cells", () => {
		expect(headerClassName("money")).toBe("domain-cell--amount");
		expect(headerClassName("count")).toBe("domain-cell--amount");
		for (const kind of ["id", "text", "status", "date", "datetime"] as const) {
			expect(headerClassName(kind)).toBeUndefined();
		}
	});
});

describe("skeletonRowCount", () => {
	it("fills a screen but never exceeds the page", () => {
		expect(skeletonRowCount(50)).toBe(18);
		expect(skeletonRowCount(5)).toBe(5);
		expect(skeletonRowCount(0)).toBe(1);
	});
});

import { describe, expect, it } from "vitest";

import {
	detailDocumentTitle,
	jsonCollapses,
	jsonLineCount,
	jsonText,
	orderMenuItems,
	physicalId,
	reasonSentence,
	relatedCapNote,
	relatedCountLabel,
} from "../src/lib/detail-copy";

describe("relatedCountLabel", () => {
	it("prints a known total over the rows shown", () => {
		expect(relatedCountLabel({ shown: 10, limit: 10, total: 100 })).toBe("100");
	});
	it("says 10+ when a capped list is full and the total is unknown", () => {
		expect(relatedCountLabel({ shown: 10, limit: 10 })).toBe("10+");
		expect(relatedCountLabel({ shown: 10, limit: 10, total: null })).toBe(
			"10+",
		);
	});
	it("prints the row count below the cap or without one", () => {
		expect(relatedCountLabel({ shown: 9, limit: 10 })).toBe("9");
		expect(relatedCountLabel({ shown: 40 })).toBe("40");
	});
});

describe("relatedCapNote", () => {
	it("names the total when the lane has one, else only what is shown", () => {
		expect(relatedCapNote({ shown: 10, limit: 10, total: 1240 })).toBe(
			"Showing newest 10 of 1,240",
		);
		expect(relatedCapNote({ shown: 10, limit: 10 })).toBe("Showing newest 10");
	});
	it("says nothing when every row is shown", () => {
		expect(relatedCapNote({ shown: 9, limit: 10 })).toBeNull();
		expect(relatedCapNote({ shown: 10, limit: 10, total: 10 })).toBeNull();
		expect(relatedCapNote({ shown: 40 })).toBeNull();
	});
});

describe("detailDocumentTitle", () => {
	it("leads with the record, or says not found", () => {
		expect(
			detailDocumentTitle({ label: "INV-1012", section: "Invoices" }),
		).toBe("INV-1012 · Invoices · Senly Studio");
		expect(
			detailDocumentTitle({ label: "", section: "Customers", notFound: true }),
		).toBe("Not found · Customers · Senly Studio");
	});
});

describe("orderMenuItems", () => {
	it("moves destructive items last and keeps each group's order", () => {
		const items = [
			{ id: "delete", destructive: true },
			{ id: "open" },
			{ id: "archive", destructive: true },
			{ id: "checkout", destructive: false },
		];
		expect(orderMenuItems(items).map((item) => item.id)).toEqual([
			"open",
			"checkout",
			"delete",
			"archive",
		]);
	});
});

describe("jsonText", () => {
	it("skips values with nothing to show", () => {
		for (const empty of [null, undefined, "  ", {}, []])
			expect(jsonText(empty)).toBeNull();
	});
	it("shows a response body's exact bytes", () => {
		expect(jsonText("{}")).toBe("{}");
		expect(jsonText('{"id":12345678901234567890}')).toBe(
			'{"id":12345678901234567890}',
		);
	});
	it("pretty-prints objects and JSON strings alike", () => {
		expect(jsonText({ received: true })).toBe('{\n  "received": true\n}');
		expect(jsonText('{"received":true}')).toBe('{\n  "received": true\n}');
		expect(jsonText('{ "error": "not found" }')).toBe(
			'{\n  "error": "not found"\n}',
		);
	});
	it("keeps a body that is not JSON as it was sent", () => {
		expect(jsonText("Bad Gateway")).toBe("Bad Gateway");
	});
});

describe("small helpers", () => {
	it("counts lines, turns a reason into one sentence, and strips the public prefix", () => {
		expect(jsonLineCount("{}")).toBe(1);
		expect(jsonLineCount('{\n  "a": 1\n}')).toBe(3);
		expect(jsonCollapses(16)).toBe(false);
		expect(jsonCollapses(17)).toBe(true);
		expect(reasonSentence("this meter is inactive")).toBe(
			"This meter is inactive.",
		);
		expect(reasonSentence("Add a line first.")).toBe("Add a line first.");
		expect(physicalId("cus_0199a0a0-0000-7000-8000-000000000002")).toBe(
			"0199a0a0-0000-7000-8000-000000000002",
		);
		expect(physicalId("bare")).toBe("bare");
	});
});

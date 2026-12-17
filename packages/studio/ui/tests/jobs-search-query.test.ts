import { describe, expect, it } from "vitest";

import {
	formatSearchField,
	formatSearchQuery,
	parseSearchQuery,
	withoutSearchField,
} from "../src/routes/jobs/search-query";

describe("parseSearchQuery", () => {
	it("reads free text alone", () => {
		expect(parseSearchQuery("  invoice   reminder ")).toEqual({
			fields: [],
			text: "invoice reminder",
		});
	});

	it("reads several field tokens between free text, in order", () => {
		expect(
			parseSearchQuery("retry customerId:cus_123 late type:invoice.paid"),
		).toEqual({
			fields: [
				{ field: "customerId", value: "cus_123" },
				{ field: "type", value: "invoice.paid" },
			],
			text: "retry late",
		});
	});

	it("reads quoted values with spaces and colons", () => {
		expect(
			parseSearchQuery('email:"ada lovelace@example.com" note:"a:b c"'),
		).toEqual({
			fields: [
				{ field: "email", value: "ada lovelace@example.com" },
				{ field: "note", value: "a:b c" },
			],
			text: "",
		});
	});

	it("reads dotted field names", () => {
		expect(parseSearchQuery("metadata.orderId:42").fields).toEqual([
			{ field: "metadata.orderId", value: "42" },
		]);
	});

	it("keeps text that only looks like a token as free text", () => {
		expect(parseSearchQuery("ratio 1:2 key: :value")).toEqual({
			fields: [],
			text: "ratio 1:2 key: :value",
		});
	});
});

describe("formatSearchQuery", () => {
	it("quotes values that hold whitespace and leaves the rest bare", () => {
		expect(formatSearchField({ field: "name", value: "Ada Lovelace" })).toBe(
			'name:"Ada Lovelace"',
		);
		expect(formatSearchField({ field: "id", value: "cus_1" })).toBe("id:cus_1");
		expect(formatSearchField({ field: "note", value: "" })).toBe('note:""');
	});

	it.each([
		"invoice reminder",
		"customerId:cus_123",
		'email:"ada lovelace@example.com" type:invoice.paid retry late',
		'note:"" text',
		"metadata.orderId:42",
	])("round-trips %s", (input) => {
		const parsed = parseSearchQuery(input);
		expect(parseSearchQuery(formatSearchQuery(parsed))).toEqual(parsed);
	});

	it("puts field tokens before free text", () => {
		expect(formatSearchQuery(parseSearchQuery("late type:paid retry"))).toBe(
			"type:paid late retry",
		);
	});
});

describe("removing a filter", () => {
	const query = 'late customerId:cus_1 email:"a b" retry';

	it("drops one field token and keeps the others and the text", () => {
		expect(withoutSearchField(query, 0)).toBe('email:"a b" late retry');
		expect(withoutSearchField(query, 1)).toBe("customerId:cus_1 late retry");
	});
});

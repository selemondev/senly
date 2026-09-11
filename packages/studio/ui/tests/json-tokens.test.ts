import { describe, expect, it } from "vitest";

import { tokenizeJson } from "../src/components/json-tokens";

const kinds = (source: string): string[] =>
	tokenizeJson(source)
		.filter((token) => token.text.trim().length > 0)
		.map((token) => `${token.kind}:${token.text}`);

describe("tokenizeJson", () => {
	it("separates a key from a string value", () => {
		expect(kinds('{"plan":"growth"}')).toEqual([
			"punctuation:{",
			'key:"plan"',
			"punctuation::",
			'string:"growth"',
			"punctuation:}",
		]);
	});

	it("tells numbers, booleans and null apart", () => {
		expect(kinds('{"a":12.5,"b":true,"c":null}')).toEqual([
			"punctuation:{",
			'key:"a"',
			"punctuation::",
			"number:12.5",
			"punctuation:,",
			'key:"b"',
			"punctuation::",
			"boolean:true",
			"punctuation:,",
			'key:"c"',
			"punctuation::",
			"null:null",
			"punctuation:}",
		]);
	});

	it("keeps an escaped quote inside the string token", () => {
		expect(kinds('{"note":"say \\"hi\\""}')).toEqual([
			"punctuation:{",
			'key:"note"',
			"punctuation::",
			'string:"say \\"hi\\""',
			"punctuation:}",
		]);
	});

	it("treats a string inside an array as a value, not a key", () => {
		expect(kinds('["a"]')).toEqual([
			"punctuation:[",
			'string:"a"',
			"punctuation:]",
		]);
	});

	it("returns malformed input unchanged rather than throwing", () => {
		expect(
			tokenizeJson('{"a": ')
				.map((token) => token.text)
				.join(""),
		).toBe('{"a": ');
	});

	it("round-trips: concatenated tokens reproduce the source", () => {
		const source = JSON.stringify(
			{ a: [1, true, null, "x"], b: { c: "d" }, e: -2.5e3 },
			null,
			2,
		);
		expect(
			tokenizeJson(source)
				.map((token) => token.text)
				.join(""),
		).toBe(source);
	});
});

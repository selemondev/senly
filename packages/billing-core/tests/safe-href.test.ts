import { describe, expect, it } from "vitest";

import { isOpenableHref, isSafeHref } from "../src/validation";

describe("isSafeHref", () => {
	it.each([
		"https://acme.test/terms",
		"HTTPS://acme.test/terms",
		"http://acme.test",
		"/pricing",
		"/terms?plan=pro#vat",
	])("accepts %s", (href) => {
		expect(isSafeHref(href)).toBe(true);
	});

	it.each([
		"javascript:alert(1)",
		"JaVaScRiPt:alert(1)",
		" javascript:alert(1)",
		"\tjavascript:alert(1)",
		"java\nscript:alert(1)",
		"java\u0000script:alert(1)",
		"data:text/html,<script>alert(1)</script>",
		"vbscript:msgbox(1)",
		"//evil.example",
		"/\\evil.example",
		"pricing",
		"mailto:billing@acme.test",
		"",
		"https://",
		"https:relative-no-slashes",
		"http:relative-no-slashes",
		"https:///evil.example",
	])("refuses %j", (href) => {
		expect(isSafeHref(href)).toBe(false);
	});
});

describe("isOpenableHref", () => {
	it.each([
		"https://wallet.example/pay",
		"wc:abc@2?relay-protocol=irn",
		"metamask://send/0x52bF",
		"phantom://browse/x",
	])("allows %s", (href) => {
		expect(isOpenableHref(href)).toBe(true);
	});

	it.each([
		"\u0001javascript:alert(1)",
		"java\nscript:alert(1)",
		"javascript:alert(1)",
		"JavaScript:alert(1)",
		"data:text/html,x",
		"vbscript:msgbox",
		"file:///etc/passwd",
		" https://wallet.example",
		"https://wallet.example\\x",
		"https:relative-no-slashes",
		"https:///evil.example",
		"/relative",
		"",
	])("rejects %j", (href) => {
		expect(isOpenableHref(href)).toBe(false);
	});
});

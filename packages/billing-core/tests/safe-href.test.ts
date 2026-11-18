import { describe, expect, it } from "vitest";

import { isSafeHref } from "../src/validation";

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
	])("refuses %j", (href) => {
		expect(isSafeHref(href)).toBe(false);
	});
});

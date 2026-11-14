import { describe, expect, it } from "vitest";

import { extractLinks, isCheckableUrl } from "./check-links.ts";

describe("extractLinks", () => {
	it("finds wiki, relative and absolute links and skips code", () => {
		const markdown = [
			"See [[M-PESA payments|M-PESA-payments]] and [[Checkout]].",
			"A [guide](Customer-portal#errors) and [issue](https://github.com/a/b/issues/1).",
			"Bare https://example.org/page.",
			"`https://skipped.org/inline`",
			"```bash",
			"curl https://skipped.org/fenced",
			"```",
		].join("\n");
		const links = extractLinks("Home.md", markdown).map(
			({ kind, link }) => `${kind}:${link}`,
		);
		expect(links).toEqual([
			"wiki:M-PESA-payments",
			"wiki:Checkout",
			"relative:Customer-portal#errors",
			"url:https://github.com/a/b/issues/1",
			"url:https://example.org/page",
		]);
	});
});

describe("isCheckableUrl", () => {
	it("skips local, placeholder and template addresses", () => {
		expect(isCheckableUrl("http://localhost:3000/x")).toBe(false);
		expect(isCheckableUrl("https://api.example.com/x")).toBe(true);
		expect(isCheckableUrl("https://example.com/x")).toBe(false);
		expect(isCheckableUrl("https://host/{id}")).toBe(false);
		expect(isCheckableUrl("https://developer.safaricom.co.ke/")).toBe(true);
	});
});

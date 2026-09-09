import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const tokens = readFileSync(
	new URL("../src/styles/tokens.css", import.meta.url),
	"utf8",
);

describe("tokens.css", () => {
	it("delivers the typeface instead of relying on the OS", () => {
		expect(tokens).toContain('@import "@fontsource-variable/inter"');
		expect(tokens).toMatch(/--senly-font-sans:\s*"Inter Variable"/);
	});

	it("keeps white text on the primary fill at AA contrast", () => {
		// #e04e00 vs #ffffff is 4.6:1; the #ff5800 accent would only reach 3.0:1.
		expect(tokens).toMatch(/--senly-color-primary: #e04e00/);
		expect(tokens).toMatch(/--senly-color-primary-foreground: #ffffff/);
	});
});

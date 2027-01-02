import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

it("explains the four-switch limit and the error on the fifth currency change", () => {
	const guide = readFileSync(
		new URL("../content/docs/checkout.mdx", import.meta.url),
		"utf8",
	);
	const limit = guide
		.split(/\n(?=- |\n)/)
		.find((paragraph) => paragraph.includes("CURRENCY_SWITCH_LIMIT_EXCEEDED"));

	expect(limit).toMatch(/\b(?:four|4)\s+(?:times|(?:currency\s+)?switches)\b/i);
	expect(limit).toMatch(/\b409\b/);
});

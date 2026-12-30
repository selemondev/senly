import { expect, it } from "vitest";

import { markdownPageLink } from "../src/lib/markdown-components";

it.each(["Billing [v1]", "Billing \\[", "Billing \\]", "Billing \\"])(
	"preserves the title and destination of an llms.txt link for %s",
	(title) => {
		const link = markdownPageLink(title, "/docs/2026-12-27/billing");
		expect(Bun.markdown.html(link)).toContain(
			`<a href="https://senly.dev/docs/2026-12-27/billing.md">${title}</a>`,
		);
	},
);

it("keeps backticks in the title separate from code in the description", () => {
	const title = "Run \\`bun";
	const link = markdownPageLink(title, "/docs/2026-12-27/install");
	expect(Bun.markdown.html(`- ${link}: Use \`bun\` to install`)).toContain(
		`<a href="https://senly.dev/docs/2026-12-27/install.md">${title}</a>: Use <code>bun</code> to install`,
	);
});

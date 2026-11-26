import { describe, expect, it } from "vitest";

import { formatToData, renderInnerHTML } from "../src/number-flow";

const PAYLOAD = "<img src=x onerror=alert(1)>";

describe("AnimatedNumber server render", () => {
	it("renders a prefix and suffix as text, never as markup", () => {
		const markup = renderInnerHTML(
			formatToData(1500, new Intl.NumberFormat("en-KE"), PAYLOAD, `"'&`),
		);

		expect(markup).not.toContain("<img");
		expect(markup).toContain("&lt;img src=x onerror=alert(1)&gt;");
		expect(markup).toContain("&quot;&#39;&amp;");
		expect(markup).toContain(
			`aria-label="&lt;img src=x onerror=alert(1)&gt;1,500&quot;&#39;&amp;"`,
		);
	});

	it("renders a plain amount unchanged", () => {
		const markup = renderInnerHTML(
			formatToData(1500, new Intl.NumberFormat("en-KE"), "KES "),
		);

		expect(markup).toContain(`aria-label="KES 1,500"`);
		expect(markup).toContain("<span>KES 1,500</span>");
		expect(markup).not.toContain("nonce=");
	});

	it("attaches an escaped nonce to every style tag when provided", () => {
		const markup = renderInnerHTML(
			formatToData(1500, new Intl.NumberFormat("en-KE"), "KES "),
			{ nonce: 'n-"123"&' },
		);

		const styleTags = markup.match(/<style\b[^>]*>/g) ?? [];
		expect(styleTags.length).toBe(2);
		for (const tag of styleTags) {
			expect(tag).toBe('<style nonce="n-&quot;123&quot;&amp;">');
		}
	});
});

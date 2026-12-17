// @vitest-environment node
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AnimatedNumber } from "../src/components/animated-number";

describe("AnimatedNumber server render (React)", () => {
	it("shows a markup prefix as escaped text next to 1,500", () => {
		const markup = renderToString(
			<AnimatedNumber
				value={1500}
				locales="en-KE"
				prefix="<img src=x onerror=alert(1)>"
			/>,
		);

		expect(markup).toContain("&lt;img src=x onerror=alert(1)&gt;1,500");
		expect(markup).not.toContain("<img");
	});

	it("places the nonce on every rendered style tag", () => {
		const markup = renderToString(
			<AnimatedNumber value={1500} locales="en-KE" nonce="csp-react-nonce" />,
		);

		const styleTags = markup.match(/<style\b[^>]*>/g) ?? [];
		expect(styleTags.length).toBe(2);
		for (const tag of styleTags) {
			expect(tag).toBe('<style nonce="csp-react-nonce">');
		}
		expect(markup).toContain('nonce="csp-react-nonce"');
	});
});

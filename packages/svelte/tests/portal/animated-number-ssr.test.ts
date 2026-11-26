// @vitest-environment node
import { render } from "svelte/server";
import { describe, expect, it } from "vitest";

import AnimatedNumber from "../../src/components/portal/AnimatedNumber.svelte";

describe("AnimatedNumber server render (Svelte)", () => {
	it("shows a markup prefix as escaped text next to 1,500", () => {
		const { body } = render(AnimatedNumber, {
			props: {
				value: 1500,
				locales: "en-KE",
				prefix: "<img src=x onerror=alert(1)>",
			},
		});

		expect(body).toContain("&lt;img src=x onerror=alert(1)&gt;1,500");
		expect(body).not.toContain("<img");
	});

	it("places the nonce on every rendered style tag", () => {
		const { body } = render(AnimatedNumber, {
			props: {
				value: 1500,
				locales: "en-KE",
				nonce: "csp-svelte-nonce",
			},
		});

		const styleTags = body.match(/<style\b[^>]*>/g) ?? [];
		expect(styleTags.length).toBe(2);
		for (const tag of styleTags) {
			expect(tag).toBe('<style nonce="csp-svelte-nonce">');
		}
		expect(body).toContain('nonce="csp-svelte-nonce"');
	});
});

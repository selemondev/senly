import { describe, expect, it } from "vitest";
// @vitest-environment node
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";

import AnimatedNumber from "../../src/components/portal/AnimatedNumber.vue";

describe("AnimatedNumber server render (Vue)", () => {
	it("shows a markup prefix as escaped text next to 1,500", async () => {
		const markup = await renderToString(
			createSSRApp({
				render: () =>
					h(AnimatedNumber, {
						value: 1500,
						locales: "en-KE",
						prefix: "<img src=x onerror=alert(1)>",
					}),
			}),
		);

		expect(markup).toContain("&lt;img src=x onerror=alert(1)&gt;1,500");
		expect(markup).not.toContain("<img");
	});

	it("places the nonce on every rendered style tag", async () => {
		const markup = await renderToString(
			createSSRApp({
				render: () =>
					h(AnimatedNumber, {
						value: 1500,
						locales: "en-KE",
						nonce: "csp-vue-nonce",
					}),
			}),
		);

		const styleTags = markup.match(/<style\b[^>]*>/g) ?? [];
		expect(styleTags.length).toBe(2);
		for (const tag of styleTags) {
			expect(tag).toBe('<style nonce="csp-vue-nonce">');
		}
		expect(markup).toContain('nonce="csp-vue-nonce"');
	});
});

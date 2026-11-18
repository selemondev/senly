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
});

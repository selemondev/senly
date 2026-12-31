import { describe, expect, it } from "vitest";

import { buildApiReference } from "../scripts/api-reference";

describe("API reference by version", () => {
	it("shows server calls and buyer HTTP requests on the same resource page", async () => {
		const files = await buildApiReference();
		const page = (name: string) =>
			files.find((file) => file.path === `docs/api/${name}.mdx`)?.content;
		expect(page("index")).toContain("billing.customers.create(");
		expect(page("products")).toContain("billing.products.create(");
		expect(page("products")).not.toContain("curl -X");
		const links = page("payment-links");
		expect(links).toContain("billing.paymentLinks.create(");
		expect(links).toContain("billing.paymentLinks.retrieve(");
		expect(links).toContain("curl -X POST");
		expect(links).toContain("/payment_links/public/");
		expect(page("test-clocks")).toContain("testClocks: true");
	});

	it("renders each contract's checkout fields and webhook payloads independently", async () => {
		const [november, december] = await Promise.all([
			buildApiReference("2026-11-26"),
			buildApiReference("2026-12-27"),
		]);
		const checkout = "docs/api/checkout-sessions.mdx";
		const previous = november.find((file) => file.path === checkout)?.content;
		const current = december.find((file) => file.path === checkout)?.content;
		expect(previous).toContain("`payment_method`");
		expect(previous).not.toContain("`selection.quote`");
		expect(previous).not.toContain("`next_action.access_code`");
		expect(current).toContain("`selection.quote`");
		expect(current).toContain("`next_action.access_code`");
		expect(current).toContain('"type": "hosted"');
		for (const [files, version] of [
			[november, "2026-11-26"],
			[december, "2026-12-27"],
		] as const) {
			const index = files.find((file) => file.path === "docs/api/index.mdx");
			expect(index?.content).toContain(`API version \`${version}\``);
			for (const path of [
				"webhook-events/index",
				"webhook-endpoints",
				"events",
			]) {
				const page = files.find((file) => file.path === `docs/api/${path}.mdx`);
				expect(page?.content, path).toContain(`"api_version": "${version}"`);
			}
		}
	});

	it("rejects unsupported dates instead of serving the latest reference", async () => {
		await expect(buildApiReference("2026-01-01")).rejects.toThrow(
			"Invalid API version",
		);
	});
});

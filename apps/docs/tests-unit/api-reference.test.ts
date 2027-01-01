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
		const checkout = page("checkout-sessions");
		expect(checkout).toContain('"base_url": "https://shop.example.com"');
		const response = (title: string) => {
			const section = checkout?.split(`\n## ${title}\n`)[1]?.split("\n## ")[0];
			const json = section?.split("```json\n")[1]?.split("\n```")[0];
			return JSON.parse(json ?? "null");
		};
		expect(response("Expire a checkout session")).toMatchObject({
			status: "EXPIRED",
			completed_at: null,
		});
		expect(response("Switch checkout session currency by token")).toMatchObject(
			{
				currency: "KES",
				alternate_currencies: ["USD"],
				amount_total: 150000,
			},
		);
		expect(response("Apply a promotion code by token")).toMatchObject({
			currency: "USD",
			amount_subtotal: 1200,
			amount_discount: 120,
			discounts: [{ code: "WELCOME10", percent_off: 10, amount: 120 }],
			amount_total: 1080,
		});
		expect(links).toContain('"url": "https://shop.example.com/buy/plink_pub_');
		expect(links).toContain(
			'"url": "https://shop.example.com/checkout/cs_pub_',
		);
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
			const events = files.find(
				(file) =>
					file.path === "docs/api/webhook-events/payments-and-checkout.mdx",
			);
			const snapshot = events?.content.split("```json\n")[1]?.split("\n```")[0];
			expect(JSON.parse(snapshot ?? "null")).toMatchObject({
				type: "checkout_session.completed",
				data: {
					checkout_session: { status: "COMPLETE", has_more_line_items: false },
				},
			});
			expect(events?.content).toContain(
				"`data.checkout_session.has_more_line_items`",
			);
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

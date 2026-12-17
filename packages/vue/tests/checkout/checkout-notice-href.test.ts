import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";

import { Checkout } from "../../src/components/checkout";

const renderNotice = (href: string) =>
	mount(Checkout, {
		props: {
			merchant: { name: "Acme" },
			product: { name: "Pro plan" },
			price: "KES 1,500",
			total: "KES 1,500",
			notice: {
				title: "Terms changed",
				action: { label: "Read the terms", href },
			},
		},
	});

describe("Checkout notice action (Vue)", () => {
	it("renders a javascript: href as text with no link", () => {
		const wrapper = renderNotice("javascript:alert(1)");

		const hrefs = wrapper
			.findAll("[href]")
			.map((el) => el.attributes("href") ?? "");
		expect(hrefs.some((href) => /^\s*javascript:/i.test(href))).toBe(false);
		expect(wrapper.text()).toContain("Read the terms");
	});

	it("renders an app path as a link", () => {
		const wrapper = renderNotice("/pricing");

		expect(wrapper.find('a[href="/pricing"]').text()).toBe("Read the terms");
	});
});

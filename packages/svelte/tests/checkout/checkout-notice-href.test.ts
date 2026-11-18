import { render } from "@testing-library/svelte";
import { afterEach, describe, expect, it } from "vitest";

import Checkout from "../../src/components/checkout/Checkout.svelte";

const renderNotice = (href: string) =>
	render(Checkout, {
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

afterEach(() => {
	document.body.innerHTML = "";
});

describe("Checkout notice action (Svelte)", () => {
	it("renders a javascript: href as text with no link", () => {
		const { container } = renderNotice("javascript:alert(1)");

		const hrefs = [...container.querySelectorAll("[href]")].map(
			(el) => el.getAttribute("href") ?? "",
		);
		expect(hrefs.some((href) => /^\s*javascript:/i.test(href))).toBe(false);
		expect(container.textContent).toContain("Read the terms");
	});

	it("renders an app path as a link", () => {
		const { container } = renderNotice("/pricing");

		expect(container.querySelector('a[href="/pricing"]')?.textContent).toBe(
			"Read the terms",
		);
	});
});

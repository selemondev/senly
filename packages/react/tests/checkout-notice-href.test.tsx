// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { Checkout, type CheckoutProps } from "../src/components/checkout";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const base: CheckoutProps = {
	merchant: { name: "Acme" },
	product: { name: "Pro plan" },
	price: "KES 1,500",
	total: "KES 1,500",
};

const renderNotice = (href: string) => {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	act(() =>
		root.render(
			<Checkout
				{...base}
				notice={{
					title: "Terms changed",
					action: { label: "Read the terms", href },
				}}
			/>,
		),
	);
	return host;
};

afterEach(() => {
	document.body.innerHTML = "";
});

describe("Checkout notice action (React)", () => {
	it("renders a javascript: href as text with no link", () => {
		const host = renderNotice("javascript:alert(1)");

		const hrefs = [...host.querySelectorAll("[href]")].map(
			(el) => el.getAttribute("href") ?? "",
		);
		expect(hrefs.some((href) => /^\s*javascript:/i.test(href))).toBe(false);
		expect(host.textContent).toContain("Read the terms");
	});

	it("renders an app path as a link", () => {
		const host = renderNotice("/pricing");

		expect(host.querySelector('a[href="/pricing"]')?.textContent).toBe(
			"Read the terms",
		);
	});
});

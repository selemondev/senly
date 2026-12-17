import * as React from "@senly/ui/react/breadcrumb";
import { render } from "@testing-library/svelte";
import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";

import BreadcrumbFixture from "./fixtures/breadcrumb-fixture.svelte";
import { cleanupReact, renderReact, snapshot } from "./layout-contract.js";

afterEach(cleanupReact);

describe("Breadcrumb", () => {
	it("matches the React DOM contract", async () => {
		const react = await renderReact(
			h(
				React.Breadcrumb,
				{ className: "consumer-class" },
				h(
					React.BreadcrumbList,
					null,
					h(
						React.BreadcrumbItem,
						null,
						h(React.BreadcrumbLink, { href: "/" }, "Home"),
					),
					h(React.BreadcrumbSeparator),
					h(React.BreadcrumbItem, null, h(React.BreadcrumbEllipsis)),
					h(React.BreadcrumbSeparator, null, "/"),
					h(
						React.BreadcrumbItem,
						null,
						h(React.BreadcrumbPage, null, "Settings"),
					),
				),
			),
		);
		const { container } = render(BreadcrumbFixture);

		expect(snapshot(container)).toEqual(snapshot(react));
		expect(container.querySelector("nav")?.getAttribute("aria-label")).toBe(
			"breadcrumb",
		);
		const separators = container.querySelectorAll(
			"[data-slot=breadcrumb-separator]",
		);
		expect(separators[0]?.querySelector("svg path")?.getAttribute("d")).toBe(
			react
				.querySelector("[data-slot=breadcrumb-separator] svg path")
				?.getAttribute("d"),
		);
		expect(separators[1]?.textContent).toBe("/");
		expect(
			container.querySelector("[data-slot=breadcrumb-ellipsis]")?.textContent,
		).toBe("…");
	});
});

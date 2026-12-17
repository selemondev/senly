import * as React from "@senly/ui/react/pagination";
import { render, screen } from "@testing-library/svelte";
import { createElement as h } from "react";
import { tick } from "svelte";
import { afterEach, describe, expect, it } from "vitest";

import PaginationFixture from "./fixtures/pagination-fixture.svelte";
import { cleanupReact, renderReact, snapshot } from "./layout-contract.js";

afterEach(cleanupReact);

function reactPagination(page: number) {
	return h(
		React.Pagination,
		null,
		h(
			React.PaginationContent,
			null,
			h(
				React.PaginationItem,
				null,
				h(React.PaginationPrevious, { href: "#1" }),
			),
			...[1, 2, 3].map((number) =>
				h(
					React.PaginationItem,
					{ key: number },
					h(
						React.PaginationLink,
						{ href: `#${number}`, isActive: number === page },
						String(number),
					),
				),
			),
			h(React.PaginationItem, null, h(React.PaginationEllipsis)),
			h(React.PaginationItem, null, h(React.PaginationNext, { href: "#3" })),
		),
	);
}

describe("Pagination", () => {
	it("matches the React DOM contract", async () => {
		const react = await renderReact(reactPagination(2));
		const { container } = render(PaginationFixture, { page: 2 });
		await tick();

		expect(snapshot(container)).toEqual(snapshot(react));
		for (const slot of ["pagination-previous", "pagination-next"]) {
			expect(
				container.querySelector(`[data-slot="${slot}"]`)?.textContent,
			).toBe(react.querySelector(`[data-slot="${slot}"]`)?.textContent);
			expect(
				container
					.querySelector(`[data-slot="${slot}"] path`)
					?.getAttribute("d"),
			).toBe(
				react.querySelector(`[data-slot="${slot}"] path`)?.getAttribute("d"),
			);
		}
	});

	it("marks only the active page with aria-current", () => {
		render(PaginationFixture, { page: 3 });

		const active = screen.getByRole("link", { name: "3" });
		expect(active.getAttribute("aria-current")).toBe("page");
		expect(active.dataset.active).toBe("true");
		expect(active.className).toBe(
			"senly-pagination__link senly-pagination__link--active",
		);
		expect(
			screen.getByRole("link", { name: "2" }).hasAttribute("aria-current"),
		).toBe(false);
		expect(screen.getByRole("navigation", { name: "pagination" })).toBeTruthy();
		expect(
			screen
				.getByRole("link", { name: "Go to next page" })
				.getAttribute("href"),
		).toBe("#3");
	});
});

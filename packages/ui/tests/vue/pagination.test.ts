import {
	Pagination as RP,
	PaginationContent as RPC,
	PaginationEllipsis as RPE,
	PaginationItem as RPI,
	PaginationLink as RPL,
	PaginationNext as RPN,
	PaginationPrevious as RPP,
} from "@senly/ui/react/pagination";
import { createElement as c } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { h } from "vue";

import {
	Pagination,
	PaginationContent,
	PaginationEllipsis,
	PaginationItem,
	PaginationLink,
	PaginationNext,
	PaginationPrevious,
} from "../../src/vue/pagination";
import { cleanup, renderReact, renderVue, snapshot } from "./data-dom";

afterEach(cleanup);

describe("Pagination", () => {
	it("matches the React DOM and marks the active page", async () => {
		const react = await renderReact(
			c(
				RP,
				null,
				c(
					RPC,
					null,
					c(RPI, null, c(RPP, { href: "#1" })),
					c(RPI, null, c(RPL, { href: "#1" }, "1")),
					c(RPI, null, c(RPL, { href: "#2", isActive: true }, "2")),
					c(RPI, null, c(RPE)),
					c(RPI, null, c(RPN, { href: "#3" })),
				),
			),
		);
		const vue = await renderVue(() =>
			h(Pagination, () =>
				h(PaginationContent, () => [
					h(PaginationItem, () => h(PaginationPrevious, { href: "#1" })),
					h(PaginationItem, () => h(PaginationLink, { href: "#1" }, () => "1")),
					h(PaginationItem, () =>
						h(PaginationLink, { href: "#2", isActive: true }, () => "2"),
					),
					h(PaginationItem, () => h(PaginationEllipsis)),
					h(PaginationItem, () => h(PaginationNext, { href: "#3" })),
				]),
			),
		);
		expect(snapshot(vue)).toEqual(snapshot(react));
		expect(vue.textContent?.replace(/\s+/g, "")).toBe(
			react.textContent?.replace(/\s+/g, ""),
		);
		expect(
			vue.querySelector('[aria-current="page"]')?.textContent?.trim(),
		).toBe("2");
	});
});

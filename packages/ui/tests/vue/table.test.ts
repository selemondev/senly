import {
	Table as ReactTable,
	TableBody as ReactTableBody,
	TableCaption as ReactTableCaption,
	TableCell as ReactTableCell,
	TableFooter as ReactTableFooter,
	TableHead as ReactTableHead,
	TableHeader as ReactTableHeader,
	TableRow as ReactTableRow,
} from "@senly/ui/react/table";
import { createElement as c } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { h } from "vue";

import {
	Table,
	TableBody,
	TableCaption,
	TableCell,
	TableFooter,
	TableHead,
	TableHeader,
	TableRow,
} from "../../src/vue/table";
import { cleanup, renderReact, renderVue, snapshot } from "./data-dom";

afterEach(cleanup);

describe("Table", () => {
	it("matches the React DOM", async () => {
		const props = {
			density: "compact",
			stickyFirstColumn: true,
			className: "x",
		} as const;
		const react = await renderReact(
			c(
				ReactTable,
				props,
				c(ReactTableCaption, null, "Cap"),
				c(
					ReactTableHeader,
					null,
					c(ReactTableRow, null, c(ReactTableHead, null, "H")),
				),
				c(
					ReactTableBody,
					null,
					c(ReactTableRow, null, c(ReactTableCell, null, "C")),
				),
				c(
					ReactTableFooter,
					null,
					c(ReactTableRow, null, c(ReactTableCell, null, "F")),
				),
			),
		);
		const vue = await renderVue(() =>
			h(
				Table,
				{ density: "compact", stickyFirstColumn: true, class: "x" },
				() => [
					h(TableCaption, () => "Cap"),
					h(TableHeader, () => h(TableRow, () => h(TableHead, () => "H"))),
					h(TableBody, () => h(TableRow, () => h(TableCell, () => "C"))),
					h(TableFooter, () => h(TableRow, () => h(TableCell, () => "F"))),
				],
			),
		);
		expect(snapshot(vue)).toEqual(snapshot(react));
		expect(vue.querySelector("table")?.className).toBe("senly-table x");
	});
});

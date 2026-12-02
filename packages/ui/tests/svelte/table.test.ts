import * as React from "@senly/ui/react/table";
import { render } from "@testing-library/svelte";
import { createElement as h } from "react";
import { tick } from "svelte";
import { afterEach, describe, expect, it } from "vitest";

import TableFixture from "./fixtures/table-fixture.svelte";
import { cleanupReact, renderReact, snapshot } from "./layout-contract.js";

afterEach(cleanupReact);

function reactTable(props: {
	density?: "default" | "compact";
	stickyFirstColumn?: boolean;
	stickyLastColumn?: boolean;
}) {
	const row = (a: string, b: string) =>
		h(
			React.TableRow,
			null,
			h(React.TableCell, null, a),
			h(React.TableCell, null, b),
		);
	return h(
		React.Table,
		{ ...props, className: "consumer-class" },
		h(React.TableCaption, null, "Invoices"),
		h(
			React.TableHeader,
			null,
			h(
				React.TableRow,
				null,
				h(React.TableHead, null, "Invoice"),
				h(React.TableHead, null, "Amount"),
			),
		),
		h(React.TableBody, null, row("INV-1", "KES 500")),
		h(React.TableFooter, null, row("Total", "KES 500")),
	);
}

describe("Table", () => {
	it.each<
		[
			string,
			{
				density?: "default" | "compact";
				stickyFirstColumn?: boolean;
				stickyLastColumn?: boolean;
			},
		]
	>([
		["default", {}],
		[
			"compact with sticky columns",
			{ density: "compact", stickyFirstColumn: true, stickyLastColumn: true },
		],
	])("matches the React DOM contract (%s)", async (_name, props) => {
		const react = await renderReact(reactTable(props));
		const { container } = render(TableFixture, props);
		await tick();

		expect(snapshot(container)).toEqual(snapshot(react));
		const table = container.querySelector("table");
		expect(table?.hasAttribute("data-sticky-first")).toBe(
			Boolean(props.stickyFirstColumn),
		);
		expect(table?.hasAttribute("data-sticky-last")).toBe(
			Boolean(props.stickyLastColumn),
		);
	});

	it("marks the container edges that hide scrolled columns", async () => {
		const { container } = render(TableFixture, { stickyFirstColumn: true });
		const scroller = container.querySelector<HTMLElement>(
			'[data-slot="table-container"]',
		);
		if (!scroller) throw new Error("missing table container");
		Object.defineProperty(scroller, "scrollWidth", {
			configurable: true,
			value: 600,
		});
		Object.defineProperty(scroller, "clientWidth", {
			configurable: true,
			value: 300,
		});

		scroller.dispatchEvent(new Event("scroll"));
		expect(scroller.hasAttribute("data-overflow-start")).toBe(false);
		expect(scroller.hasAttribute("data-overflow-end")).toBe(true);

		scroller.scrollLeft = 300;
		Object.defineProperty(scroller, "scrollLeft", {
			configurable: true,
			value: 300,
		});
		scroller.dispatchEvent(new Event("scroll"));
		expect(scroller.hasAttribute("data-overflow-start")).toBe(true);
		expect(scroller.hasAttribute("data-overflow-end")).toBe(false);
	});
});

import { ScrollArea as ReactScrollArea } from "@senly/ui/react/scroll-area";
import { render, screen } from "@testing-library/svelte";
import { createElement as h } from "react";
import { tick } from "svelte";
import { afterEach, describe, expect, it } from "vitest";

import ScrollAreaFixture from "./fixtures/scroll-area-fixture.svelte";
import { cleanupReact, renderReact, snapshot } from "./layout-contract.js";

afterEach(cleanupReact);

describe("ScrollArea", () => {
	it("matches the React DOM contract", async () => {
		const react = await renderReact(
			h(
				ReactScrollArea,
				{ className: "consumer-class", style: { height: 100 } },
				h("p", null, "Release notes"),
			),
		);
		const { container } = render(ScrollAreaFixture);
		await tick();

		const except = { "scroll-area-viewport": ["class"] };
		expect(snapshot(container, except)).toEqual(snapshot(react, except));
		expect(
			container
				.querySelector('[data-slot="scroll-area-viewport"]')
				?.classList.contains("senly-scroll-area__viewport"),
		).toBe(true);
	});

	it("renders the content inside the viewport", () => {
		render(ScrollAreaFixture);
		const viewport = screen
			.getByText("Release notes")
			.closest('[data-slot="scroll-area-viewport"]');

		expect(viewport?.className).toBe("senly-scroll-area__viewport");
		expect(
			viewport?.closest('[data-slot="scroll-area"]')?.getAttribute("role"),
		).toBe("presentation");
	});
});

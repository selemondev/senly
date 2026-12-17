import { AspectRatio as ReactAspectRatio } from "@senly/ui/react/aspect-ratio";
import { render } from "@testing-library/svelte";
import { createElement as h } from "react";
import { createRawSnippet } from "svelte";
import { afterEach, describe, expect, it } from "vitest";

import AspectRatio from "../../src/svelte/components/aspect-ratio.svelte";
import { cleanupReact, renderReact, snapshot } from "./layout-contract.js";

afterEach(cleanupReact);

describe("AspectRatio", () => {
	it("matches the React DOM contract and applies the ratio", async () => {
		const react = await renderReact(
			h(ReactAspectRatio, { ratio: 16 / 9, className: "consumer-class" }),
		);
		const { container } = render(AspectRatio, {
			ratio: 16 / 9,
			class: "consumer-class",
			style: "max-width: 10px",
			children: createRawSnippet(() => ({ render: () => '<img alt="" />' })),
		});
		const box = container.querySelector<HTMLElement>(
			"[data-slot=aspect-ratio]",
		);

		expect(snapshot(container)).toEqual(snapshot(react));
		expect(box?.style.aspectRatio).toContain(String(16 / 9));
		expect(box?.style.maxWidth).toBe("10px");
	});
});

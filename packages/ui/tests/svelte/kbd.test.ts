import { Kbd as ReactKbd } from "@senly/ui/react/kbd";
import { render } from "@testing-library/svelte";
import { createElement as h } from "react";
import { createRawSnippet } from "svelte";
import { afterEach, describe, expect, it } from "vitest";

import Kbd from "../../src/svelte/components/kbd.svelte";
import { cleanupReact, renderReact, snapshot } from "./layout-contract.js";

afterEach(cleanupReact);

describe("Kbd", () => {
	it("matches the React DOM contract", async () => {
		const react = await renderReact(
			h(ReactKbd, { className: "consumer-class" }, "⌘K"),
		);
		const { container } = render(Kbd, {
			class: "consumer-class",
			children: createRawSnippet(() => ({ render: () => "<span>⌘K</span>" })),
		});

		expect(snapshot(container)).toEqual(snapshot(react));
		expect(container.querySelector("kbd")?.textContent).toBe("⌘K");
	});
});

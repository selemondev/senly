import { Separator as ReactSeparator } from "@senly/ui/react/separator";
import { render } from "@testing-library/svelte";
import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";

import Separator from "../../src/svelte/components/separator.svelte";
import { cleanupReact, renderReact, snapshot } from "./layout-contract.js";

afterEach(cleanupReact);

describe("Separator", () => {
	it.each(["horizontal", "vertical"] as const)(
		"matches the React DOM contract when %s",
		async (orientation) => {
			const react = await renderReact(
				h(ReactSeparator, { orientation, className: "consumer-class" }),
			);
			const { container } = render(Separator, {
				orientation,
				class: "consumer-class",
			});

			expect(snapshot(container)).toEqual(snapshot(react));
		},
	);
});

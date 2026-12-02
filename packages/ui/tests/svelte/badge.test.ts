import { Badge as ReactBadge } from "@senly/ui/react/badge";
import { render } from "@testing-library/svelte";
import { createElement as h } from "react";
import { createRawSnippet } from "svelte";
import { afterEach, describe, expect, it } from "vitest";

import Badge from "../../src/svelte/components/badge.svelte";
import { cleanupReact, renderReact, snapshot } from "./layout-contract.js";

afterEach(cleanupReact);

const text = (value: string) =>
	createRawSnippet(() => ({ render: () => `<span>${value}</span>` }));

describe("Badge", () => {
	it.each(["default", "secondary", "outline", "destructive"] as const)(
		"matches the React DOM contract for the %s variant",
		async (variant) => {
			const react = await renderReact(h(ReactBadge, { variant }, "Paid"));
			const { container } = render(Badge, { variant, children: text("Paid") });

			expect(snapshot(container)).toEqual(snapshot(react));
		},
	);
});

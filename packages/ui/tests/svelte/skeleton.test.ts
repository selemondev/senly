import { Skeleton as ReactSkeleton } from "@senly/ui/react/skeleton";
import { render } from "@testing-library/svelte";
import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";

import Skeleton from "../../src/svelte/components/skeleton.svelte";
import { cleanupReact, renderReact, snapshot } from "./layout-contract.js";

afterEach(cleanupReact);

describe("Skeleton", () => {
	it("matches the React DOM contract", async () => {
		const react = await renderReact(
			h(ReactSkeleton, { className: "consumer-class" }),
		);
		const { container } = render(Skeleton, { class: "consumer-class" });

		expect(snapshot(container)).toEqual(snapshot(react));
	});
});

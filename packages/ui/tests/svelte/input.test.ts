import { Input as ReactInput } from "@senly/ui/react/input";
import { render } from "@testing-library/svelte";
import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";

import Input from "../../src/svelte/components/input.svelte";
import { renderReact, snapshot, unmountReact } from "./forms-contract.js";

afterEach(unmountReact);

describe("Input", () => {
	it("matches the React DOM contract", async () => {
		const props = {
			"aria-label": "Search",
			placeholder: "Find",
			disabled: true,
		};
		const react = await renderReact(h(ReactInput, props));
		const { container } = render(Input, props);

		expect(snapshot(container)).toEqual(snapshot(react));
	});
});

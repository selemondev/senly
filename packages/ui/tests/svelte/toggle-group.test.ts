import {
	ToggleGroup as ReactToggleGroup,
	ToggleGroupItem as ReactToggleGroupItem,
} from "@senly/ui/react/toggle-group";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";

import ToggleGroupFixture from "./fixtures/toggle-group-fixture.svelte";
import { renderReact, snapshot, unmountReact } from "./forms-contract.js";

afterEach(unmountReact);

describe("ToggleGroup", () => {
	it("matches the React DOM contract", async () => {
		const react = await renderReact(
			h(
				ReactToggleGroup,
				{ defaultValue: ["7d"], "aria-label": "Range" },
				h(ReactToggleGroupItem, { value: "7d" }, "7 days"),
				h(ReactToggleGroupItem, { value: "30d" }, "30 days"),
				h(ReactToggleGroupItem, { value: "90d", disabled: true }, "90 days"),
			),
		);
		const { container } = render(ToggleGroupFixture, { value: ["7d"] });
		const except = { "toggle-group-item": ["tabindex"] };

		expect(snapshot(container, except)).toEqual(snapshot(react, except));
	});

	it("moves focus between items with the arrow keys", async () => {
		render(ToggleGroupFixture, { value: ["7d"] });
		screen.getByRole("button", { name: "7 days" }).focus();

		await userEvent.keyboard("{ArrowRight}");
		expect(document.activeElement).toBe(
			screen.getByRole("button", { name: "30 days" }),
		);
	});
});

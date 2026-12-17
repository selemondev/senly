import * as React from "@senly/ui/react/tabs";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement as h } from "react";
import { tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

import TabsFixture from "./fixtures/tabs-fixture.svelte";
import { cleanupReact, renderReact, snapshot } from "./layout-contract.js";

afterEach(cleanupReact);

const except = { "*": ["data-state"] };

describe("Tabs", () => {
	it("matches the React DOM contract", async () => {
		const react = await renderReact(
			h(
				React.Tabs,
				{ defaultValue: "a" },
				h(
					React.TabsList,
					null,
					h(React.TabsTrigger, { value: "a" }, "A"),
					h(React.TabsTrigger, { value: "b" }, "B"),
					h(React.TabsTrigger, { value: "c", disabled: true }, "C"),
				),
				h(React.TabsContent, { value: "a" }, "pa"),
				h(React.TabsContent, { value: "b" }, "pb"),
			),
		);
		const { container } = render(TabsFixture);
		await tick();

		expect(snapshot(container, except)).toEqual(snapshot(react, except));
	});

	it.each(["", "missing", "c"])(
		"falls back to the first enabled tab when the value is %j",
		async (value) => {
			const onValueChange = vi.fn();
			render(TabsFixture, { value, onValueChange });
			await tick();

			expect(screen.getByTestId("value").textContent).toBe("a");
			expect(onValueChange).toHaveBeenCalledWith("a");
			expect(
				screen.getByRole("tab", { name: "A" }).hasAttribute("data-active"),
			).toBe(true);
			expect(screen.getByRole("tabpanel").textContent?.trim()).toBe("pa");
		},
	);

	it("selects a tab on click and shows only its panel", async () => {
		render(TabsFixture);

		await userEvent.click(screen.getByRole("tab", { name: "B" }));
		const tab = screen.getByRole("tab", { name: "B" });
		expect(screen.getByTestId("value").textContent).toBe("b");
		expect(tab.hasAttribute("data-active")).toBe(true);
		expect(screen.getByRole("tabpanel").textContent?.trim()).toBe("pb");
		expect(screen.queryByText("pa")).toBeNull();
	});

	it("moves focus with arrows without selecting, then selects with Enter", async () => {
		render(TabsFixture);
		screen.getByRole("tab", { name: "A" }).focus();

		await userEvent.keyboard("{ArrowRight}");
		expect(document.activeElement).toBe(screen.getByRole("tab", { name: "B" }));
		expect(screen.getByTestId("value").textContent).toBe("a");

		await userEvent.keyboard("{Enter}");
		expect(screen.getByTestId("value").textContent).toBe("b");
	});

	it("selects on focus with activateOnFocus", async () => {
		render(TabsFixture, { activateOnFocus: true });
		screen.getByRole("tab", { name: "A" }).focus();

		await userEvent.keyboard("{ArrowRight}");
		expect(screen.getByTestId("value").textContent).toBe("b");
	});

	it("skips a disabled tab", async () => {
		render(TabsFixture);
		const disabled = screen.getByRole("tab", { name: "C" });

		expect(disabled.getAttribute("aria-disabled")).toBe("true");
		await userEvent.click(disabled);
		expect(screen.getByTestId("value").textContent).toBe("a");
	});
});

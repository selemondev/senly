import { Slider as ReactSlider } from "@senly/ui/react/slider";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement as h } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import Slider from "../../src/svelte/components/slider.svelte";
import SliderFixture from "./fixtures/slider-fixture.svelte";
import { renderReact, snapshot, unmountReact } from "./forms-contract.js";

afterEach(unmountReact);

function styleOf(element: Element | null): Record<string, string> {
	const style = element?.getAttribute("style") ?? "";
	return Object.fromEntries(
		style
			.split(";")
			.map((rule) => rule.split(":").map((part) => part.trim()))
			.filter(([property]) => property && property !== "z-index"),
	);
}

const positions: Array<[string, number | number[]]> = [
	["single 40", 40],
	["range 20-60", [20, 60]],
];

const except = { "senly-slider__thumb": ["role", "tabindex", "aria-disabled"] };

describe("Slider", () => {
	it.each([
		["single", { defaultValue: 30 }, { value: 30 }],
		[
			"disabled",
			{ defaultValue: 20, disabled: true },
			{ value: 20, disabled: true },
		],
	] as const)(
		"matches the React DOM contract, %s",
		async (_, reactProps, props) => {
			const react = await renderReact(
				h(ReactSlider, { "aria-label": "Volume", ...reactProps }),
			);
			const { container } = render(Slider, {
				"aria-label": "Volume",
				...props,
			});

			expect(snapshot(container, except)).toEqual(snapshot(react, except));
		},
	);

	it.each(positions)(
		"positions the thumb and indicator like React, %s",
		async (_, value) => {
			const react = await renderReact(
				h(ReactSlider, { "aria-label": "Volume", defaultValue: value }),
			);
			const { container } = render(Slider, {
				"aria-label": "Volume",
				value,
			});

			for (const part of [".senly-slider__thumb", ".senly-slider__indicator"]) {
				expect(styleOf(container.querySelector(part))).toEqual(
					styleOf(react.querySelector(part)),
				);
			}
		},
	);

	it("steps with the arrow keys and jumps with Home and End", async () => {
		const onValueChange = vi.fn();
		render(Slider, { value: 30, onValueChange });
		screen.getByRole("slider").focus();

		await userEvent.keyboard("{ArrowRight}");
		expect(onValueChange).toHaveBeenLastCalledWith(31);
		await userEvent.keyboard("{End}");
		expect(onValueChange).toHaveBeenLastCalledWith(100);
		await userEvent.keyboard("{Home}");
		expect(onValueChange).toHaveBeenLastCalledWith(0);
	});

	it("keeps a single number bound as a number and a range as an array", async () => {
		render(SliderFixture, { value: [20, 60] });
		const [low] = screen.getAllByRole("slider");

		low?.focus();
		await userEvent.keyboard("{ArrowRight}");
		expect(screen.getByTestId("value").textContent).toBe("21,60");
	});

	it("does not move when disabled", async () => {
		render(SliderFixture, { disabled: true });
		screen.getByRole("slider").focus();

		await userEvent.keyboard("{ArrowRight}");
		expect(screen.getByTestId("value").textContent).toBe("30");
	});
});

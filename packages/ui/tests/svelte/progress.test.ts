import { Progress as ReactProgress } from "@senly/ui/react/progress";
import { render, screen } from "@testing-library/svelte";
import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";

import Progress from "../../src/svelte/components/progress.svelte";
import { cleanupReact, renderReact, snapshot } from "./layout-contract.js";

afterEach(cleanupReact);

describe("Progress", () => {
	it.each([60, null, 100, 150])(
		"matches the React DOM contract for value %s",
		async (value) => {
			const react = await renderReact(
				h(ReactProgress, { value, className: "consumer-class" }),
			);
			const { container } = render(Progress, {
				value,
				class: "consumer-class",
			});

			expect(snapshot(container)).toEqual(snapshot(react));
		},
	);

	it("fills the indicator to the value's share of the range", () => {
		const { container } = render(Progress, { value: 30, min: 20, max: 40 });
		const bar = screen.getByRole("progressbar");
		const indicator = container.querySelector<HTMLElement>(
			".senly-progress__indicator",
		);

		expect(indicator?.style.width).toBe("50%");
		expect(bar.getAttribute("aria-valuenow")).toBe("30");
		expect(bar.getAttribute("aria-valuetext")).toBe("50%");
	});

	it("uses getAriaValueText and format for the accessible text", () => {
		render(Progress, {
			value: 3,
			max: 4,
			format: { style: "decimal" },
			getAriaValueText: (formatted: string) => `${formatted} of 4 steps`,
		});

		expect(screen.getByRole("progressbar").getAttribute("aria-valuetext")).toBe(
			"3 of 4 steps",
		);
	});
});

import * as React from "@senly/ui/react/carousel";
import { render, screen, waitFor } from "@testing-library/svelte";
import { createElement as h } from "react";
import { tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

import CarouselFixture from "./fixtures/carousel-fixture.svelte";
import { cleanupReact, renderReact, snapshot } from "./layout-contract.js";

afterEach(cleanupReact);

function reactCarousel(orientation: "horizontal" | "vertical") {
	return h(
		React.Carousel,
		{ orientation, "aria-label": "Plans" },
		h(
			React.CarouselContent,
			null,
			h(React.CarouselItem, null, "One"),
			h(React.CarouselItem, null, "Two"),
		),
		h(React.CarouselPrevious),
		h(React.CarouselNext),
	);
}

describe("Carousel", () => {
	it.each(["horizontal", "vertical"] as const)(
		"matches the React DOM contract (%s)",
		async (orientation) => {
			const react = await renderReact(reactCarousel(orientation));
			const { container } = render(CarouselFixture, { orientation });
			await tick();

			expect(snapshot(container)).toEqual(snapshot(react));
		},
	);

	it("hands the Embla API to setApi and labels the slides", async () => {
		const setApi = vi.fn();
		render(CarouselFixture, { setApi });

		await waitFor(() => expect(setApi).toHaveBeenCalled());
		const api = setApi.mock.calls[0]?.[0];
		expect(api?.slideNodes()).toHaveLength(2);
		expect(
			screen
				.getByRole("region", { name: "Plans" })
				.getAttribute("aria-roledescription"),
		).toBe("carousel");
		expect(screen.getAllByRole("group")).toHaveLength(2);
		expect(
			screen
				.getByRole("button", { name: "Previous slide" })
				.hasAttribute("disabled"),
		).toBe(true);
	});
});

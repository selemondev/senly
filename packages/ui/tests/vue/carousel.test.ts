import {
	Carousel as RC,
	CarouselContent as RCC,
	CarouselItem as RCI,
	CarouselNext as RCN,
	CarouselPrevious as RCP,
} from "@senly/ui/react/carousel";
import { createElement as c } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { h } from "vue";

import {
	Carousel,
	CarouselContent,
	CarouselItem,
	CarouselNext,
	CarouselPrevious,
	useCarousel,
} from "../../src/vue/carousel";
import { cleanup, renderReact, renderVue, snapshot } from "./data-dom";

afterEach(cleanup);

describe("Carousel", () => {
	it.each(["horizontal", "vertical"] as const)(
		"matches the React DOM when %s",
		async (orientation) => {
			const react = await renderReact(
				c(
					RC,
					{ orientation, className: "x" },
					c(RCC, null, c(RCI, null, "One"), c(RCI, null, "Two")),
					c(RCP),
					c(RCN),
				),
			);
			const vue = await renderVue(() =>
				h(Carousel, { orientation, class: "x" }, () => [
					h(CarouselContent, () => [
						h(CarouselItem, () => "One"),
						h(CarouselItem, () => "Two"),
					]),
					h(CarouselPrevious),
					h(CarouselNext),
				]),
			);
			const strip = (host: HTMLElement) =>
				snapshot(host).map(({ tag, attributes }) => {
					const { disabled: _d, ...kept } = attributes;
					return { tag, attributes: kept };
				});
			expect(strip(vue)).toEqual(strip(react));
		},
	);

	it("throws when useCarousel is used outside a Carousel", async () => {
		await expect(
			renderVue(() =>
				h({
					setup() {
						useCarousel();
						return () => null;
					},
				}),
			),
		).rejects.toThrow("useCarousel must be used within a <Carousel>");
	});
});

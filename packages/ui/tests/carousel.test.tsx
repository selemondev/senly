import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
	Carousel,
	CarouselContent,
	CarouselItem,
	CarouselNext,
	CarouselPrevious,
} from "../src/carousel";

describe("Carousel", () => {
	it("composes a carousel with content, items, and controls", () => {
		const markup = renderToStaticMarkup(
			<Carousel className="consumer-class">
				<CarouselContent>
					<CarouselItem>One</CarouselItem>
					<CarouselItem>Two</CarouselItem>
				</CarouselContent>
				<CarouselPrevious />
				<CarouselNext />
			</Carousel>,
		);

		expect(markup).toContain('data-slot="carousel"');
		expect(markup).toContain('data-slot="carousel-content"');
		expect(markup).toContain('data-slot="carousel-item"');
		expect(markup).toContain('aria-roledescription="carousel"');
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("One");
	});
});

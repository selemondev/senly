import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Slider } from "../src/slider";

describe("Slider", () => {
	it("renders a slider with its track, indicator, and thumb", () => {
		const markup = renderToStaticMarkup(
			<Slider defaultValue={30} className="consumer-class" />,
		);

		expect(markup).toContain('data-slot="slider"');
		expect(markup).toContain("senly-slider__track");
		expect(markup).toContain("senly-slider__thumb");
		expect(markup).toContain("consumer-class");
	});
});

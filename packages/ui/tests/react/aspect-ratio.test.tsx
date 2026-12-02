import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AspectRatio } from "../../src/aspect-ratio";

describe("AspectRatio", () => {
	it("applies the ratio and exposes its slot", () => {
		const markup = renderToStaticMarkup(
			<AspectRatio ratio={16 / 9} className="consumer-class">
				<img src="/x.jpg" alt="" />
			</AspectRatio>,
		);

		expect(markup).toContain('data-slot="aspect-ratio"');
		expect(markup).toContain("senly-aspect-ratio");
		expect(markup).toContain("aspect-ratio");
		expect(markup).toContain("consumer-class");
	});
});

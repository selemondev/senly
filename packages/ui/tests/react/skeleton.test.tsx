import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Skeleton } from "../../src/skeleton";

describe("Skeleton", () => {
	it("renders a placeholder surface and exposes its slot", () => {
		const markup = renderToStaticMarkup(
			<Skeleton
				className="consumer-class"
				style={{ width: 120, height: 16 }}
			/>,
		);

		expect(markup).toContain('data-slot="skeleton"');
		expect(markup).toContain("senly-skeleton");
		expect(markup).toContain("consumer-class");
	});
});

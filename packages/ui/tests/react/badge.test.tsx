import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Badge } from "../../src/badge";

describe("Badge", () => {
	it("defaults to the brand variant and exposes its state", () => {
		const markup = renderToStaticMarkup(<Badge>New</Badge>);

		expect(markup).toContain('data-slot="badge"');
		expect(markup).toContain('data-variant="default"');
		expect(markup).toContain("senly-badge--default");
		expect(markup).toContain("New");
	});

	it("applies the requested variant and consumer classes", () => {
		const markup = renderToStaticMarkup(
			<Badge variant="destructive" className="consumer-class">
				Overdue
			</Badge>,
		);

		expect(markup).toContain("senly-badge--destructive");
		expect(markup).toContain("consumer-class");
	});
});

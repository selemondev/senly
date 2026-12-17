import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Progress } from "../../src/progress";

describe("Progress", () => {
	it("renders an accessible progressbar with its slot", () => {
		const markup = renderToStaticMarkup(
			<Progress value={60} className="consumer-class" />,
		);

		expect(markup).toContain('role="progressbar"');
		expect(markup).toContain('aria-valuenow="60"');
		expect(markup).toContain('data-slot="progress"');
		expect(markup).toContain("senly-progress");
		expect(markup).toContain("consumer-class");
	});
});

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Checkbox } from "../../src/checkbox";

describe("Checkbox", () => {
	it("renders an accessible checkbox with its slot", () => {
		const markup = renderToStaticMarkup(
			<Checkbox className="consumer-class" defaultChecked />,
		);

		expect(markup).toContain('role="checkbox"');
		expect(markup).toContain('data-slot="checkbox"');
		expect(markup).toContain("senly-checkbox");
		expect(markup).toContain("consumer-class");
	});

	it("reflects the disabled state", () => {
		const markup = renderToStaticMarkup(<Checkbox disabled />);

		expect(markup).toContain("disabled");
	});
});

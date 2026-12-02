import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Switch } from "../../src/switch";

describe("Switch", () => {
	it("renders an accessible switch with its thumb slot", () => {
		const markup = renderToStaticMarkup(
			<Switch className="consumer-class" defaultChecked />,
		);

		expect(markup).toContain('role="switch"');
		expect(markup).toContain('data-slot="switch"');
		expect(markup).toContain('data-slot="switch-thumb"');
		expect(markup).toContain("senly-switch");
		expect(markup).toContain("consumer-class");
	});

	it("reflects the disabled state", () => {
		const markup = renderToStaticMarkup(<Switch disabled />);

		expect(markup).toContain("disabled");
	});
});

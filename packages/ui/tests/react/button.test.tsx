import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Button } from "../../src/button";

describe("Button", () => {
	it("uses safe native defaults and exposes its design-system state", () => {
		const markup = renderToStaticMarkup(
			<Button className="consumer-class">Save</Button>,
		);

		expect(markup).toContain('type="button"');
		expect(markup).toContain('data-slot="button"');
		expect(markup).toContain('data-variant="default"');
		expect(markup).toContain('data-size="default"');
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("senly-button");
		expect(markup).toContain("senly-button--default");
	});

	it("applies variants while preserving native button properties", () => {
		const markup = renderToStaticMarkup(
			<Button type="submit" variant="destructive" disabled>
				Delete
			</Button>,
		);

		expect(markup).toContain('type="submit"');
		expect(markup).toContain("senly-button--destructive");
		expect(markup).toContain('disabled=""');
	});

	it("marks a pending button busy while keeping it focusable", () => {
		const markup = renderToStaticMarkup(<Button pending>Save</Button>);

		expect(markup).toContain('aria-busy="true"');
		expect(markup).toContain('aria-disabled="true"');
		expect(markup).toContain("data-pending");
		expect(markup).not.toContain(' disabled=""');
		expect(markup).not.toContain('tabindex="-1"');
	});
});

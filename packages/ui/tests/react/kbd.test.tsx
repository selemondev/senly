import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Kbd } from "../../src/kbd";

describe("Kbd", () => {
	it("renders a keyboard key with its slot", () => {
		const markup = renderToStaticMarkup(
			<Kbd className="consumer-class">⌘K</Kbd>,
		);

		expect(markup).toContain('data-slot="kbd"');
		expect(markup).toContain("senly-kbd");
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("⌘K");
	});
});

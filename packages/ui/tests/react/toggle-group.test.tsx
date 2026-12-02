import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ToggleGroup, ToggleGroupItem } from "../../src/toggle-group";

describe("ToggleGroup", () => {
	it("renders a group of toggle items with design-system slots", () => {
		const markup = renderToStaticMarkup(
			<ToggleGroup defaultValue={["bold"]} className="consumer-class">
				<ToggleGroupItem value="bold">B</ToggleGroupItem>
				<ToggleGroupItem value="italic">I</ToggleGroupItem>
			</ToggleGroup>,
		);

		expect(markup).toContain('data-slot="toggle-group"');
		expect(markup).toContain('data-slot="toggle-group-item"');
		expect(markup).toContain("senly-toggle-group__item");
		expect(markup).toContain("consumer-class");
	});
});

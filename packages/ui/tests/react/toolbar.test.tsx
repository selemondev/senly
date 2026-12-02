import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Toolbar, ToolbarButton, ToolbarSeparator } from "../../src/toolbar";

describe("Toolbar", () => {
	it("composes buttons and separators with design-system slots", () => {
		const markup = renderToStaticMarkup(
			<Toolbar className="consumer-class">
				<ToolbarButton>Bold</ToolbarButton>
				<ToolbarSeparator />
				<ToolbarButton>Italic</ToolbarButton>
			</Toolbar>,
		);

		expect(markup).toContain('data-slot="toolbar"');
		expect(markup).toContain('data-slot="toolbar-button"');
		expect(markup).toContain("senly-toolbar__button");
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("Bold");
	});
});

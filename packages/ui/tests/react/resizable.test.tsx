import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
	ResizableHandle,
	ResizablePanel,
	ResizablePanelGroup,
} from "../../src/resizable";

describe("Resizable", () => {
	it("composes a panel group with a handle and design-system slots", () => {
		const markup = renderToStaticMarkup(
			<ResizablePanelGroup orientation="horizontal" className="consumer-class">
				<ResizablePanel defaultSize={50}>Left</ResizablePanel>
				<ResizableHandle withHandle />
				<ResizablePanel defaultSize={50}>Right</ResizablePanel>
			</ResizablePanelGroup>,
		);

		expect(markup).toContain('data-slot="resizable-panel-group"');
		expect(markup).toContain('data-slot="resizable-handle"');
		expect(markup).toContain("senly-resizable");
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("Left");
	});
});

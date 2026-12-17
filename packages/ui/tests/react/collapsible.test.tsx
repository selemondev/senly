import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "../../src/collapsible";

describe("Collapsible", () => {
	it("composes trigger and panel with design-system slots", () => {
		const markup = renderToStaticMarkup(
			<Collapsible defaultOpen className="consumer-class">
				<CollapsibleTrigger>Toggle</CollapsibleTrigger>
				<CollapsibleContent>Hidden content</CollapsibleContent>
			</Collapsible>,
		);

		expect(markup).toContain('data-slot="collapsible"');
		expect(markup).toContain('data-slot="collapsible-trigger"');
		expect(markup).toContain('data-slot="collapsible-content"');
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("Toggle");
	});
});

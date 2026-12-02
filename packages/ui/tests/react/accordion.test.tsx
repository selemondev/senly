import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
	Accordion,
	AccordionContent,
	AccordionItem,
	AccordionTrigger,
} from "../../src/accordion";

describe("Accordion", () => {
	it("composes items, triggers, and panels with design-system slots", () => {
		const markup = renderToStaticMarkup(
			<Accordion defaultValue={["one"]} className="consumer-class">
				<AccordionItem value="one">
					<AccordionTrigger>Question one</AccordionTrigger>
					<AccordionContent>Answer one</AccordionContent>
				</AccordionItem>
			</Accordion>,
		);

		expect(markup).toContain('data-slot="accordion"');
		expect(markup).toContain('data-slot="accordion-item"');
		expect(markup).toContain('data-slot="accordion-trigger"');
		expect(markup).toContain('data-slot="accordion-content"');
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("Question one");
	});
});

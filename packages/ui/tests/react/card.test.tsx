import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
	Card,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from "../../src/card";

describe("Card", () => {
	it("composes slots and exposes design-system data attributes", () => {
		const markup = renderToStaticMarkup(
			<Card className="consumer-class">
				<CardHeader>
					<CardTitle>Invoice</CardTitle>
					<CardDescription>Due in 7 days</CardDescription>
				</CardHeader>
				<CardContent>Body</CardContent>
				<CardFooter>Footer</CardFooter>
			</Card>,
		);

		expect(markup).toContain('data-slot="card"');
		expect(markup).toContain('data-slot="card-header"');
		expect(markup).toContain('data-slot="card-title"');
		expect(markup).toContain('data-slot="card-description"');
		expect(markup).toContain('data-slot="card-content"');
		expect(markup).toContain('data-slot="card-footer"');
		expect(markup).toContain("senly-card");
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("Invoice");
	});
});

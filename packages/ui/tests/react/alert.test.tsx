import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Alert, AlertDescription, AlertTitle } from "../../src/alert";

describe("Alert", () => {
	it("renders an accessible alert with title and description slots", () => {
		const markup = renderToStaticMarkup(
			<Alert className="consumer-class">
				<AlertTitle>Heads up</AlertTitle>
				<AlertDescription>Your trial ends soon.</AlertDescription>
			</Alert>,
		);

		expect(markup).toContain('role="alert"');
		expect(markup).toContain('data-slot="alert"');
		expect(markup).toContain('data-variant="default"');
		expect(markup).toContain('data-slot="alert-title"');
		expect(markup).toContain('data-slot="alert-description"');
		expect(markup).toContain("consumer-class");
	});

	it("applies the destructive variant", () => {
		const markup = renderToStaticMarkup(
			<Alert variant="destructive">
				<AlertTitle>Payment failed</AlertTitle>
			</Alert>,
		);

		expect(markup).toContain("senly-alert--destructive");
	});

	it("applies the warning variant", () => {
		const markup = renderToStaticMarkup(
			<Alert variant="warning">
				<AlertTitle>Price not activated</AlertTitle>
			</Alert>,
		);

		expect(markup).toContain('data-variant="warning"');
		expect(markup).toContain("senly-alert--warning");
	});
});

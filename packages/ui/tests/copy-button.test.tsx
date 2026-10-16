import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CopyButton } from "../src/copy-button";

describe("CopyButton", () => {
	it("names an icon-only button after its subject and starts with an empty status", () => {
		const markup = renderToStaticMarkup(
			<CopyButton value="cus_1" subject="customer ID" />,
		);

		expect(markup).toContain('aria-label="Copy customer ID"');
		expect(markup).toMatch(/<span role="status"[^>]*><\/span>/);
	});

	it("leaves a labelled button named by its label", () => {
		const markup = renderToStaticMarkup(
			<CopyButton value={() => "{}"} subject="payload">
				Copy
			</CopyButton>,
		);

		expect(markup).not.toContain("aria-label");
	});
});

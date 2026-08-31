import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Button } from "../src";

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
		expect(markup).toContain("focus-visible:outline-solid");
	});

	it("applies variants while preserving native button properties", () => {
		const markup = renderToStaticMarkup(
			<Button type="submit" variant="destructive" disabled>
				Delete
			</Button>,
		);

		expect(markup).toContain('type="submit"');
		expect(markup).toContain('data-variant="destructive"');
		expect(markup).toContain("bg-destructive");
		expect(markup).toContain("focus-visible:outline-destructive");
		expect(markup).toContain('disabled=""');
	});
});

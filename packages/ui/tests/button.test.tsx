import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Button } from "../src";

describe("Button", () => {
	it("defaults to a non-submitting button and forwards native props", () => {
		const markup = renderToStaticMarkup(
			<Button className="primary">Save</Button>,
		);

		expect(markup).toBe('<button type="button" class="primary">Save</button>');
	});

	it("allows consumers to select another native button type", () => {
		const markup = renderToStaticMarkup(<Button type="submit">Submit</Button>);

		expect(markup).toBe('<button type="submit">Submit</button>');
	});
});

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../../src/select";

describe("Select", () => {
	it("renders its trigger and composes without throwing", () => {
		const markup = renderToStaticMarkup(
			<Select>
				<SelectTrigger className="consumer-class">
					<SelectValue placeholder="Pick one" />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value="a">Option A</SelectItem>
					<SelectItem value="b">Option B</SelectItem>
				</SelectContent>
			</Select>,
		);

		expect(markup).toContain('data-slot="select-trigger"');
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("senly-select-trigger");
		expect(markup).not.toContain("Option A");
	});

	it("keeps inline options inside the server-rendered field", () => {
		const markup = renderToStaticMarkup(
			<Select>
				<SelectTrigger>
					<SelectValue />
				</SelectTrigger>
				<SelectContent portal={false}>
					<SelectItem value="a">Option A</SelectItem>
				</SelectContent>
			</Select>,
		);
		expect(markup).toContain("Option A");
		expect(markup).toContain("hidden");
	});
});

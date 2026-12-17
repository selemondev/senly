import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Combobox, ComboboxInput } from "../../src/combobox";

describe("Combobox", () => {
	it("renders its input and composes without throwing", () => {
		const markup = renderToStaticMarkup(
			<Combobox>
				<ComboboxInput
					className="consumer-class"
					placeholder="Search frameworks…"
				/>
			</Combobox>,
		);

		expect(markup).toContain('data-slot="combobox-input"');
		expect(markup).toContain("senly-input");
		expect(markup).toContain("consumer-class");
	});
});

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetTitle,
	SheetTrigger,
} from "../../src/sheet";

describe("Sheet", () => {
	it("renders its trigger and composes without throwing", () => {
		const markup = renderToStaticMarkup(
			<Sheet>
				<SheetTrigger className="consumer-class">Open</SheetTrigger>
				<SheetContent side="left">
					<SheetTitle>Menu</SheetTitle>
					<SheetDescription>Navigate the app</SheetDescription>
				</SheetContent>
			</Sheet>,
		);

		expect(markup).toContain('data-slot="sheet-trigger"');
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("Open");
	});
});

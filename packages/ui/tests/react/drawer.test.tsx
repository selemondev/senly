import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
	Drawer,
	DrawerContent,
	DrawerTitle,
	DrawerTrigger,
} from "../../src/drawer";

describe("Drawer", () => {
	it("renders its trigger and composes without throwing", () => {
		const markup = renderToStaticMarkup(
			<Drawer>
				<DrawerTrigger className="consumer-class">Open</DrawerTrigger>
				<DrawerContent>
					<DrawerTitle>Filters</DrawerTitle>
				</DrawerContent>
			</Drawer>,
		);

		expect(markup).toContain('data-slot="drawer-trigger"');
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("Open");
	});
});

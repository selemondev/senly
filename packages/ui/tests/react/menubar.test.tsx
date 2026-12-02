import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
	Menubar,
	MenubarContent,
	MenubarItem,
	MenubarMenu,
	MenubarTrigger,
} from "../../src/menubar";

describe("Menubar", () => {
	it("renders a bar with a menu trigger and composes without throwing", () => {
		const markup = renderToStaticMarkup(
			<Menubar className="consumer-class">
				<MenubarMenu>
					<MenubarTrigger>File</MenubarTrigger>
					<MenubarContent>
						<MenubarItem>New</MenubarItem>
					</MenubarContent>
				</MenubarMenu>
			</Menubar>,
		);

		expect(markup).toContain('data-slot="menubar"');
		expect(markup).toContain('data-slot="menubar-trigger"');
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("File");
	});
});

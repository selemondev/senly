import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "../../src/dropdown-menu";

describe("DropdownMenu", () => {
	it("renders its trigger and composes without throwing", () => {
		const markup = renderToStaticMarkup(
			<DropdownMenu>
				<DropdownMenuTrigger className="consumer-class">
					Menu
				</DropdownMenuTrigger>
				<DropdownMenuContent>
					<DropdownMenuItem>Edit</DropdownMenuItem>
					<DropdownMenuItem variant="destructive">Delete</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>,
		);

		expect(markup).toContain('data-slot="dropdown-menu-trigger"');
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("Menu");
	});
});

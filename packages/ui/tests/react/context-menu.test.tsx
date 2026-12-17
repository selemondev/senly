import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuTrigger,
} from "../../src/context-menu";

describe("ContextMenu", () => {
	it("renders its trigger and composes without throwing", () => {
		const markup = renderToStaticMarkup(
			<ContextMenu>
				<ContextMenuTrigger className="consumer-class">
					Right click
				</ContextMenuTrigger>
				<ContextMenuContent>
					<ContextMenuItem>Copy</ContextMenuItem>
					<ContextMenuItem variant="destructive">Delete</ContextMenuItem>
				</ContextMenuContent>
			</ContextMenu>,
		);

		expect(markup).toContain('data-slot="context-menu-trigger"');
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("Right click");
	});
});

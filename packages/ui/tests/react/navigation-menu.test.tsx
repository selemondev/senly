import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
	NavigationMenu,
	NavigationMenuContent,
	NavigationMenuItem,
	NavigationMenuLink,
	NavigationMenuList,
	NavigationMenuTrigger,
} from "../../src/navigation-menu";

describe("NavigationMenu", () => {
	it("renders a list with a trigger and composes without throwing", () => {
		const markup = renderToStaticMarkup(
			<NavigationMenu className="consumer-class">
				<NavigationMenuList>
					<NavigationMenuItem>
						<NavigationMenuTrigger>Products</NavigationMenuTrigger>
						<NavigationMenuContent>
							<NavigationMenuLink href="/a">Analytics</NavigationMenuLink>
						</NavigationMenuContent>
					</NavigationMenuItem>
				</NavigationMenuList>
			</NavigationMenu>,
		);

		expect(markup).toContain('data-slot="navigation-menu"');
		expect(markup).toContain('data-slot="navigation-menu-trigger"');
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("Products");
	});
});

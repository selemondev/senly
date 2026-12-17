// @vitest-environment node
import { render } from "svelte/server";
import { describe, expect, it } from "vitest";

import Fixture from "./fixtures/navigation-menu-fixture.svelte";

describe("NavigationMenu server render", () => {
	it("renders an open menu with a preset value", () => {
		const { body } = render(Fixture, { props: { value: "a" } });

		expect(body).toContain('data-slot="navigation-menu"');
		expect(body).toContain('class="senly-nav-menu__positioner"');
		expect(body).toContain("left: 0px;");
		expect(body).toMatch(
			/<button[^>]*data-popup-open=""[^>]*data-slot="navigation-menu-trigger"/,
		);
	});
});

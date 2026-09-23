import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "../src/tabs";

describe("Tabs", () => {
	it("composes list, triggers, and panels with design-system slots", () => {
		const markup = renderToStaticMarkup(
			<Tabs defaultValue="account" className="consumer-class">
				<TabsList>
					<TabsTrigger value="account">Account</TabsTrigger>
					<TabsTrigger value="billing">Billing</TabsTrigger>
				</TabsList>
				<TabsContent value="account">Account panel</TabsContent>
			</Tabs>,
		);

		expect(markup).toContain('data-slot="tabs"');
		expect(markup).toContain('data-slot="tabs-list"');
		expect(markup).toContain('data-slot="tabs-trigger"');
		expect(markup).toContain("senly-tabs__trigger");
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("Account");
	});

	// tabs.css paints the selected segment from `[data-active]`; if Base UI
	// renames the attribute again the selected style silently goes dead.
	it("marks only the active trigger with the attribute tabs.css targets", () => {
		const markup = renderToStaticMarkup(
			<Tabs defaultValue="billing">
				<TabsList>
					<TabsTrigger value="account">Account</TabsTrigger>
					<TabsTrigger value="billing">Billing</TabsTrigger>
				</TabsList>
			</Tabs>,
		);
		const triggers = markup.match(/<button[^>]*>/g) ?? [];

		expect(triggers).toHaveLength(2);
		expect(triggers[0]).not.toMatch(/\sdata-active(=|\s|>)/);
		expect(triggers[1]).toMatch(/\sdata-active(=|\s|>)/);
	});
});

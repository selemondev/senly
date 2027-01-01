import { test } from "@e2e-dev/web";
import { expect, type Screen } from "e2e";

const TITLE = "Prebuilt billing components for React, Vue, and Svelte";

async function showComponents(screen: Screen) {
	const chapter = screen.getByRole("region", TITLE);
	await chapter.scrollIntoView();
	await expect(chapter.getByRole("tablist", "Billing screens")).toBeVisible();
	return chapter;
}

const SCREENS = [
	{ tab: "Pricing table", compact: "Pricing", role: "heading", name: "Scale" },
	{
		tab: "Customer portal",
		compact: "Portal",
		role: "navigation",
		name: "Billing sections",
	},
	{ tab: "Invoices", role: "heading", name: "Invoice ACME-0041" },
	{ tab: "Usage", role: "heading", name: "Usage" },
	{ tab: "Checkout", role: "textbox", name: "Email" },
] as const;

test("the Components chapter shows the component a visitor clicks", async ({
	app,
	screen,
}) => {
	await app.open("/");
	const chapter = await showComponents(screen);
	await expect(chapter.getByRole("heading", TITLE)).toBeVisible();
	await expect(chapter).not.toContainText("KES");
	for (const { tab, role, name } of SCREENS) {
		await chapter.getByRole("tab", tab).tap();
		await expect(chapter.getByRole("tab", tab)).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(
			chapter.getByRole(role, name, { exact: true }).first(),
		).toBeVisible();
	}
});

test("the Components tabs open from the keyboard", async ({
	app,
	screen,
	browser,
}) => {
	await app.open("/");
	const chapter = await showComponents(screen);
	await chapter.getByRole("tab", "Checkout").tap();
	for (const { tab, role, name } of SCREENS.slice(0, 4)) {
		await browser.keyboard.press("ArrowRight");
		await browser.keyboard.press("Enter");
		await expect(chapter.getByRole("tab", tab)).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(
			chapter.getByRole(role, name, { exact: true }).first(),
		).toBeVisible();
	}
	await browser.keyboard.press("Home");
	await browser.keyboard.press(" ");
	await expect(chapter.getByRole("tab", "Checkout")).toHaveAttribute(
		"aria-selected",
		"true",
	);
	await expect(
		chapter.getByRole("textbox", "Email", { exact: true }).first(),
	).toBeVisible();
});

for (const width of [360, 1440]) {
	test(`the page has no horizontal overflow at ${width}px`, async ({
		app,
		screen,
		browser,
	}) => {
		await browser.setViewport({ width, height: 900 });
		await app.open("/");
		const chapter = await showComponents(screen);
		for (const item of SCREENS) {
			const tab = width === 360 && "compact" in item ? item.compact : item.tab;
			await chapter.getByRole("tab", tab).tap();
			const overflow = await browser.evaluate(
				() =>
					document.documentElement.scrollWidth -
					document.documentElement.clientWidth,
			);
			expect(overflow).toBeLessThanOrEqual(0);
		}
	});
}

test("the site stays light even when a dark preference was saved", async ({
	app,
	screen,
	browser,
}) => {
	await browser.addInitScript(() => localStorage.setItem("theme", "dark"));
	await app.open("/");
	await expect(browser.locator("html")).toHaveAttribute(
		"class",
		/^(?!.*\bdark\b)/,
	);
	await expect(screen.getByRole("button", /theme/i)).toHaveCount(0);
});

for (const theme of ["light"] as const) {
	test(`the showcased component looks like a finished product card in ${theme} mode`, async ({
		app,
		agent,
		screen,
		browser,
	}) => {
		await app.open("/");
		const chapter = await showComponents(screen);
		await chapter.getByRole("tab", "Customer portal").tap();
		await expect(
			chapter.getByRole("navigation", "Billing sections", { exact: true }),
		).toBeVisible();
		await chapter.getByRole("button", "Overview", { exact: true }).tap();
		await expect
			.poll(() =>
				browser.evaluate(() => {
					const card = document
						.querySelector("#components [inert][aria-hidden='true']")
						?.parentElement?.querySelector(":scope > :not([inert])");
					return card ? getComputedStyle(card).transform : "missing";
				}),
			)
			.toBe("none");
		await browser.evaluate(() => {
			document
				.querySelector("#components [inert][aria-hidden='true']")
				?.parentElement?.scrollIntoView({ block: "center" });
			return null;
		});
		await agent.assert(
			`Below the Billing screens tabs in "${TITLE}", the frontmost card is an account portal in ${theme} colours and is crisp: a left sidebar titled "Billing" with Overview, Subscriptions, Invoices, Payment methods, Usage and Access links and "Powered by Senly" with "ada@acme.dev" at its bottom, and a main pane titled "Overview". The card's outer border, top edge and bottom edge are all on screen. The main pane shows a current plan priced in US dollars (USD) and an upcoming invoice; further sections may continue below inside the pane's own scroll area, which is intended. The dimmed cards partly hidden behind or beside it are intended decoration, not defects.`,
			{ vision: true },
		);
	});
}

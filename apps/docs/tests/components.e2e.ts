import { test } from "@e2e-dev/web";
import { expect } from "e2e";

const TITLE = "Add ready-made billing screens";

const ROWS = [
	{ row: "Pricing table", role: "heading", name: "Scale" },
	{ row: "Customer portal", role: "navigation", name: "Billing sections" },
	{ row: "Invoices", role: "heading", name: "Invoice ACME-0042" },
	{ row: "Usage", role: "heading", name: "Usage" },
	{ row: "Checkout", role: "textbox", name: "Email" },
] as const;

test("the Components chapter shows the component a visitor clicks", async ({
	app,
	screen,
}) => {
	await app.open("/");
	const chapter = screen.getByRole("region", TITLE);
	await expect(chapter.getByRole("heading", TITLE)).toBeVisible();
	for (const { row, role, name } of ROWS) {
		await chapter.getByRole("button", row, { exact: true }).first().tap();
		await expect(
			chapter.getByRole("button", row, { exact: true }).first(),
		).toHaveAttribute("aria-expanded", "true");
		await expect(
			chapter.getByRole(role, name, { exact: true }).first(),
		).toBeVisible();
	}
});

test("the Components rows open from the keyboard", async ({
	app,
	screen,
	browser,
}) => {
	await app.open("/");
	const chapter = screen.getByRole("region", TITLE);
	await chapter.getByRole("button", "Checkout", { exact: true }).focus();
	for (const { row, role, name } of ROWS.slice(0, 4)) {
		await browser.keyboard.press("ArrowDown");
		await browser.keyboard.press("Enter");
		await expect(
			chapter.getByRole("button", row, { exact: true }).first(),
		).toHaveAttribute("aria-expanded", "true");
		await expect(
			chapter.getByRole(role, name, { exact: true }).first(),
		).toBeVisible();
	}
	await browser.keyboard.press("Home");
	await browser.keyboard.press(" ");
	await expect(
		chapter.getByRole("button", "Checkout", { exact: true }),
	).toHaveAttribute("aria-expanded", "true");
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
		const chapter = screen.getByRole("region", TITLE);
		for (const { row } of ROWS) {
			await chapter.getByRole("button", row, { exact: true }).first().tap();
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
		const chapter = screen.getByRole("region", TITLE);
		await chapter.getByRole("button", "Customer portal", { exact: true }).tap();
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
			`To the right of the "${TITLE}" list, the frontmost card is an account portal in ${theme} colours and is crisp: a left sidebar titled "Billing" with Overview, Subscriptions, Invoices, Payment methods, Usage and Access links and "Powered by Senly" with "ada@acme.dev" at its bottom, and a main pane titled "Overview". The card's outer border, top edge and bottom edge are all on screen. The main pane shows a current plan priced in Kenyan shillings (KES) and an upcoming invoice; further sections may continue below inside the pane's own scroll area, which is intended. The dimmed cards partly hidden behind or beside it are intended decoration, not defects.`,
			{ vision: true },
		);
	});
}

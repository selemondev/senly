import { test } from "@e2e-dev/web";
import { expect } from "e2e";

const TITLE = "Billing screens, ready to ship";

const ROWS = [
	{ row: "Pricing table", role: "heading", name: "Scale" },
	{ row: "Customer portal", role: "heading", name: "Billing history" },
	{ row: "Invoices", role: "heading", name: "Invoice ACME-0042" },
	{ row: "Usage", role: "heading", name: "Usage" },
	{ row: "Checkout", role: "button", name: "Pay" },
] as const;

test("the Components chapter shows the component a visitor clicks", async ({
	app,
	screen,
}) => {
	await app.open("/");
	const chapter = screen.getByRole("region", TITLE);
	await expect(chapter.getByRole("heading", TITLE)).toBeVisible();
	for (const { row, role, name } of ROWS) {
		await chapter.getByRole("button", row, { exact: true }).tap();
		await expect(
			chapter.getByRole("button", row, { exact: true }),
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
			chapter.getByRole("button", row, { exact: true }),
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
		chapter.getByRole("button", "Pay", { exact: true }),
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
			await chapter.getByRole("button", row, { exact: true }).tap();
			const overflow = await browser.evaluate(
				() =>
					document.documentElement.scrollWidth -
					document.documentElement.clientWidth,
			);
			expect(overflow).toBeLessThanOrEqual(0);
		}
	});
}

for (const theme of ["light", "dark"] as const) {
	test(`the showcased component looks like a finished product card in ${theme} mode`, async ({
		app,
		agent,
		screen,
		browser,
	}) => {
		await browser.addInitScript(
			(value: string) => localStorage.setItem("theme", value),
			theme,
		);
		await app.open("/");
		const chapter = screen.getByRole("region", TITLE);
		await chapter.getByRole("button", "Customer portal", { exact: true }).tap();
		await expect(
			chapter.getByRole("heading", "Billing history", { exact: true }),
		).toBeVisible();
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
			`To the right of the "${TITLE}" list, the frontmost card titled "Billing" uses ${theme} colours and is crisp: its border, its top edge and its bottom "Account" row with "ada@acme.dev" are all on screen and not cut off. It shows a current plan, a payment method and a billing history list. Grey bars in place of amounts are intended placeholders, and the dimmed cards partly hidden behind or beside it are intended decoration, not defects.`,
			{ vision: true },
		);
	});
}

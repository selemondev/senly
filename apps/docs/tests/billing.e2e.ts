import { test } from "@e2e-dev/web";
import { expect } from "e2e";

const TITLE = "Charge five ways with one SDK";

const MODELS = [
	{ tab: "One-time", scene: "one-time", file: "one-time.ts" },
	{ tab: "Subscriptions", scene: "subscriptions", file: "subscriptions.ts" },
	{ tab: "Usage", scene: "usage", file: "usage.ts" },
	{ tab: "Seats", scene: "seats", file: "seats.ts" },
	{ tab: "AI agents", scene: "agents", file: "agents.ts" },
] as const;

test("clicking a billing model shows its code and its scene", async ({
	app,
	screen,
	browser,
}) => {
	await app.open("/");
	const chapter = screen.getByRole("region", TITLE);
	const tabs = chapter.getByRole("tablist", "Billing models");
	for (const { tab, scene, file } of MODELS) {
		await tabs.getByRole("tab", tab, { exact: true }).tap();
		await expect(tabs.getByRole("tab", tab, { exact: true })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(
			browser.locator(`[data-model-scene="${scene}"][data-active]`),
		).toBeVisible();
		await expect(
			browser.locator(`[data-active] [data-scene="${scene}"]`),
		).toBeVisible();
		await expect(chapter.getByRole("region", `${file} source`)).toBeVisible();
	}
});

test("the billing models switch from the keyboard", async ({
	app,
	screen,
	browser,
}) => {
	await app.open("/");
	const chapter = screen.getByRole("region", TITLE);
	const tabs = chapter.getByRole("tablist", "Billing models");
	await tabs.getByRole("tab", "One-time", { exact: true }).tap();
	for (const { tab, scene } of MODELS.slice(1)) {
		await browser.keyboard.press("ArrowRight");
		await expect(tabs.getByRole("tab", tab, { exact: true })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(
			browser.locator(`[data-active] [data-scene="${scene}"]`),
		).toBeVisible();
	}
	await browser.keyboard.press("Home");
	await expect(
		tabs.getByRole("tab", "One-time", { exact: true }),
	).toHaveAttribute("aria-selected", "true");
	await browser.keyboard.press("End");
	await expect(
		browser.locator('[data-active] [data-scene="agents"]'),
	).toBeVisible();
});

for (const width of [360, 1440]) {
	test(`the Billing chapter causes no horizontal overflow at ${width}px`, async ({
		app,
		screen,
		browser,
	}) => {
		await browser.setViewport({ width, height: 900 });
		await app.open("/");
		const tabs = screen
			.getByRole("region", TITLE)
			.getByRole("tablist", "Billing models");
		for (const { tab } of MODELS) {
			await tabs.getByRole("tab", tab, { exact: true }).tap();
			const overflow = await browser.evaluate(
				() =>
					document.documentElement.scrollWidth -
					document.documentElement.clientWidth,
			);
			expect(overflow).toBeLessThanOrEqual(0);
		}
	});
}

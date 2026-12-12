import { test } from "@e2e-dev/web";
import { expect } from "e2e";

test("Get started opens the Quickstart", async ({ app, screen, browser }) => {
	await app.open("/");
	await screen.getByRole("link", "Get started").first().tap();
	await expect(browser).toHaveURL("/docs");
	await expect(
		screen.getByRole("heading", "Quickstart", { level: 1 }),
	).toBeVisible();
	await expect(browser.locator("pre code").first()).toBeAttached();
});

test("install tabs switch the command and its copy button", async ({
	app,
	screen,
}) => {
	await app.open("/");
	const tabs = screen.getByRole("tablist", "Package manager").first();
	for (const [manager, command] of [
		["pnpm", "pnpm add @senly/core"],
		["yarn", "yarn add @senly/core"],
		["bun", "bun add @senly/core"],
		["npm", "npm install @senly/core"],
	] as const) {
		await tabs.getByRole("tab", manager).tap();
		await expect(tabs.getByRole("tab", manager)).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(
			screen.getByRole("button", `Copy command: ${command}`).first(),
		).toBeVisible();
	}
});

for (const width of [360, 1440]) {
	test(`Senly setup keeps its height when switching files at ${width}px`, async ({
		app,
		browser,
		screen,
	}) => {
		await browser.setViewport({ width, height: 900 });
		await app.open("/");
		const tabs = screen.getByRole("tablist", "Senly setup");
		await expect(
			browser.locator("#hero .code-window .code-window__indicator"),
		).toBeVisible({
			timeout: 15000,
		});
		const height = () =>
			browser.evaluate(
				() =>
					document.querySelector("#hero .code-window")!.getBoundingClientRect()
						.height,
			);
		const initial = await height();
		for (const [file, snippet] of [
			["billing.ts", "createSenly("],
			["auth.ts", "betterAuth("],
			["db.ts", "new Pool("],
			["checkout.ts", "billing.checkout.sessions.create("],
		] as const) {
			await tabs.getByRole("tab", file).tap();
			await expect(browser.locator("#hero .code-window__code")).toContainText(
				snippet,
			);
			await expect(browser.locator("#hero .code-leaving")).toHaveCount(0);
			expect(await height()).toBe(initial);
		}
	});
}

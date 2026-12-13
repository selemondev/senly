import { test } from "@e2e-dev/web";
import { expect } from "e2e";

test("the hero and closing section copy the billing setup instructions", async ({
	app,
	browser,
}) => {
	await app.open("/");
	await browser.evaluate(() => {
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: {
				writeText: async (value: string) => {
					document.documentElement.dataset.copied = value;
				},
			},
		});
		return null;
	});
	for (const id of ["#hero", "#get-started"]) {
		const section = browser.locator(id);
		await section.scrollIntoView();
		await expect(section).toContainText("Add Senly billing to my app");
		await section.getByRole("button", "Copy prompt").tap();
		await expect(section.getByRole("button", "Copied")).toBeVisible();
		const prompt = await browser.evaluate(() => {
			const text = document.documentElement.dataset.copied ?? "";
			delete document.documentElement.dataset.copied;
			return text;
		});
		for (const step of [
			"npm install -D @senlys/cli@next",
			"pnpm add -D @senlys/cli@next",
			"yarn add -D @senlys/cli@next",
			"bun add -D @senlys/cli@next",
			"senly init --dry-run --no-migrate",
			"@senlys/core",
			"senly migrate --dry-run",
			"senly trigger invoice.paid",
			"/docs/checkout.md",
			"/docs/subscriptions.md",
			"/docs/metering.md",
			"/docs/invoices.md",
		])
			expect(prompt).toContain(step);
	}
});

test("mobile visitors can copy the prompt manually without clipboard access", async ({
	app,
	browser,
}) => {
	await browser.setViewport({ width: 390, height: 844 });
	await app.open("/");
	await browser.evaluate(() => {
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: undefined,
		});
		return null;
	});
	const hero = browser.locator("#hero");
	await hero.getByRole("button", "Copy prompt").tap();
	const prompt = hero.getByRole("textbox", "Billing prompt");
	await expect(prompt).toBeVisible();
	expect(
		await browser.evaluate(
			() =>
				document.querySelector<HTMLTextAreaElement>("#hero textarea")?.value ??
				"",
		),
	).toContain("Add Senly billing to my app.");
	await hero.getByRole("button", "Dismiss prompt").tap();
	await expect(prompt).toHaveCount(0);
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

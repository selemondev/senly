import { test } from "@e2e-dev/web";
import { expect } from "e2e";

test("the UI page switches screens from its tabs", async ({ app, screen }) => {
	await app.open("/ui");
	const tabs = screen.getByRole("tablist", "Billing screens");
	for (const name of [
		"Pricing table",
		"Customer portal",
		"Invoices",
		"Usage",
		"Checkout",
	]) {
		await tabs.getByRole("tab", name, { exact: true }).tap();
		await expect(tabs.getByRole("tab", name, { exact: true })).toHaveAttribute(
			"aria-selected",
			"true",
		);
	}
});

test("Get started on the UI page opens the installation guide", async ({
	app,
	screen,
	browser,
}) => {
	await app.open("/ui");
	await screen.getByRole("link", "Get started").first().tap();
	await expect(browser).toHaveURL("/docs/ui/installation");
	await expect(
		screen.getByRole("heading", "Installation", { level: 1 }),
	).toBeVisible();
});

test("the Product menu links UI to its page", async ({
	app,
	screen,
	browser,
}) => {
	await app.open("/");
	await screen.getByRole("button", "Product").first().tap();
	await screen.getByRole("link", /^UI\b/).first().tap();
	await expect(browser).toHaveURL("/ui");
});

test("the framework tabs switch the install command and code, and survive a reload", async ({
	app,
	screen,
	browser,
}) => {
	await app.open("/ui");
	const tabs = screen.getByRole("tablist", "Framework");
	for (const framework of ["Svelte", "React", "Vue"]) {
		await tabs.getByRole("tab", framework, { exact: true }).tap();
		await expect(
			screen.getByRole("region", framework + " checkout example"),
		).toContainText("@senlys/" + framework.toLowerCase());
	}
	await expect(tabs.getByRole("tab", "Vue", { exact: true })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	await expect(
		screen.getByRole("button", "Copy command: npm install @senlys/vue@next"),
	).toBeVisible();
	await expect(
		screen.getByRole("region", "Vue checkout example"),
	).toContainText("Checkout.vue");

	await browser.reload();
	await expect(
		screen
			.getByRole("tablist", "Framework")
			.getByRole("tab", "Vue", { exact: true }),
	).toHaveAttribute("aria-selected", "true");
	await expect(
		screen.getByRole("button", "Copy command: npm install @senlys/vue@next"),
	).toBeVisible();
});

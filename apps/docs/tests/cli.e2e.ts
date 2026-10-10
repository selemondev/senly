import { test } from "@e2e-dev/web";
import { expect } from "e2e";

const HERO = "Billing from the command line";

test("every CLI section renders", async ({ app, screen }) => {
	await app.open("/cli");
	await expect(screen.getByRole("heading", HERO, { level: 1 })).toBeVisible();
	for (const title of [
		"App setup",
		"Safe migrations",
		"Setup checks",
		"Test payments",
		"Coding agents",
		"Scripts and CI",
		"Billing in one command",
	]) {
		await expect(screen.getByRole("heading", title)).toBeAttached();
	}
});

test("the Product menu links to the CLI page", async ({
	app,
	screen,
	browser,
}) => {
	await app.open("/");
	await screen.getByRole("button", "Product").first().tap();
	await screen
		.getByRole("link", "CLI Setup, migrations, checks and payment logs")
		.first()
		.tap();
	await expect(browser).toHaveURL("/cli");
	await expect(screen.getByRole("heading", HERO, { level: 1 })).toBeVisible();
});

import { test } from "@e2e-dev/web";
import { expect } from "e2e";

const HERO = "Customers, invoices and their database rows.";
// The demo boots PGlite from a snapshot in a worker before the first route renders.
const BOOT_TIMEOUT = 60_000;

test("every Studio section renders", async ({ app, screen }) => {
	await app.open("/studio");
	await expect(screen.getByRole("heading", HERO, { level: 1 })).toBeVisible();
	for (const title of [
		"Each customer, down to its database row.",
		"Each delivery, and the endpoint's response.",
		"SQL against the billing tables, with writes confirmed.",
		"Each meter, with its prices and recorded usage.",
		"API docs that match the running app.",
		"Every billing record, one command away.",
	]) {
		await expect(screen.getByRole("heading", title)).toBeAttached();
	}
	await expect(screen.getByRole("link", "Open full screen")).toHaveAttribute(
		"href",
		"/studio/app/",
	);
});

test("the live Studio loads in place and shows the real Customers page", async ({
	app,
	screen,
	browser,
}) => {
	await app.open("/studio");
	await screen.getByRole("button", "Try the live Studio").tap();
	await expect(screen.getByText("The live Studio is ready.")).toBeAttached({
		timeout: BOOT_TIMEOUT,
	});
	await expect(
		browser
			.frameLocator('iframe[title="Studio live demo"]')
			.getByRole("heading", "Customers", { level: 1 }),
	).toBeVisible();
});

test("the full-screen demo opens on Customers", async ({ app, screen }) => {
	await app.open("/studio/app/#/customers");
	await expect(
		screen.getByRole("heading", "Customers", { level: 1 }),
	).toBeVisible({ timeout: BOOT_TIMEOUT });
});

test("the API Reference lists the app's operations", async ({
	app,
	screen,
}) => {
	await app.open("/studio/reference/");
	const nav = screen.getByRole("navigation", "API reference");
	await expect(nav).toBeVisible({ timeout: BOOT_TIMEOUT });
	await expect(nav.getByText(/^[1-9]\d* operations$/)).toBeVisible();
});

test("the home page links to the Studio page", async ({
	app,
	screen,
	browser,
}) => {
	await app.open("/");
	await screen.getByRole("link", "Explore Studio").tap();
	await expect(browser).toHaveURL(/\/studio\/?$/);
	await expect(screen.getByRole("heading", HERO, { level: 1 })).toBeVisible();
});

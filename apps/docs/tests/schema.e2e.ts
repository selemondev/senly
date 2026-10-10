import { test } from "@e2e-dev/web";
import { expect } from "e2e";

const HERO = "One schema for PostgreSQL and MySQL";
// The engine loads in a worker once the playground scrolls near.
const ENGINE_TIMEOUT = 30_000;

test("every Schema section renders", async ({ app, screen }) => {
	await app.open("/schema");
	await expect(screen.getByRole("heading", HERO, { level: 1 })).toBeVisible();
	for (const title of [
		"Two databases",
		"Safe migrations",
		"Live database diff",
		"Plugin tables",
		"Row types",
		"Schema in one package",
	]) {
		await expect(screen.getByRole("heading", title)).toBeAttached();
	}
});

test("typing a column into the playground adds it to the PostgreSQL output", async ({
	app,
	browser,
}) => {
	await app.open("/schema");
	const playground = browser.locator("[data-schema-playground]");
	await playground.scrollIntoView();
	await expect(
		browser.locator('[data-schema-playground][data-engine="ready"]'),
	).toBeAttached({ timeout: ENGINE_TIMEOUT });
	const postgres = browser.locator('[data-output="postgres"]');
	await expect(postgres).not.toContainText('"phone"');

	// The customers `name` column, the only starter line with `length: 120`.
	await browser
		.locator('[data-schema-playground] .cm-line:has-text("length: 120")')
		.tap();
	await browser.keyboard.press("End");
	await browser.keyboard.press("Enter");
	await browser.keyboard.type('phone: column.string("phone", { length: 32 }),');

	await expect(postgres).toContainText('"phone" varchar(32)', {
		timeout: ENGINE_TIMEOUT,
	});
});

test("the Product menu links to the Schema page", async ({
	app,
	screen,
	browser,
}) => {
	await app.open("/");
	await screen.getByRole("button", "Product").first().tap();
	await screen
		.getByRole("link", "Schema Billing tables in PostgreSQL or MySQL")
		.first()
		.tap();
	await expect(browser).toHaveURL("/schema");
	await expect(screen.getByRole("heading", HERO, { level: 1 })).toBeVisible();
});

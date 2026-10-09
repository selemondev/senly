import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import {
	FAILED_DELIVERY,
	FEATURED_CUSTOMER,
	physicalId,
	SAVED_QUERIES,
} from "../src/components/studio/fixture";

const HERO = "Every billing record, and the row behind it.";

const quantity = (text: string | null): number =>
	Number((text ?? "").replace(/[^\d.]/g, ""));

test("every Studio section renders", async ({ app, screen }) => {
	await app.open("/studio");
	await expect(screen.getByRole("heading", HERO, { level: 1 })).toBeVisible();
	for (const title of [
		"One command. No deploy.",
		"Billing objects, down to the SQL row.",
		"Follow a webhook, then send it again.",
		"Query the billing tables directly.",
		"Test metered billing before launch.",
		"Every billing object, one sidebar away.",
		"Open Studio on a Senly app.",
	]) {
		await expect(screen.getByRole("heading", title)).toBeAttached();
	}
});

test("the replica sidebar switches pages", async ({ app, screen }) => {
	await app.open("/studio");
	const nav = screen
		.getByRole("region", "Senly Studio demo")
		.getByRole("navigation", "Studio");
	await nav.getByRole("button", "Invoices").tap();
	await expect(nav.getByRole("button", "Invoices")).toHaveAttribute(
		"aria-current",
		"page",
	);
	await nav.getByRole("button", "Webhooks").tap();
	await expect(nav.getByRole("button", "Webhooks")).toHaveAttribute(
		"aria-current",
		"page",
	);
	await expect(nav.getByRole("button", "Invoices")).not.toHaveAttribute(
		"aria-current",
		"page",
	);
});

test("the command palette navigates the replica", async ({ app, screen }) => {
	await app.open("/studio");
	const replica = screen.getByRole("region", "Senly Studio demo");
	await replica.getByRole("button", "Search actions").tap();
	const palette = screen.getByRole("dialog", "Command palette");
	await expect(palette.getByPlaceholder("Search actions")).toBeFocused();
	await palette.getByRole("option", "Go to SQL").tap();
	await expect(palette).toBeHidden();
	await expect(
		replica.getByRole("navigation", "Studio").getByRole("button", "SQL"),
	).toHaveAttribute("aria-current", "page");
});

test("the customer demo opens the database row behind the record", async ({
	app,
	screen,
}) => {
	await app.open("/studio");
	const demo = screen.getByRole("region", "Customer record and row demo");
	await demo.getByRole("button", "More actions").tap();
	await screen.getByRole("menuitem", "Open in database").tap();
	const table = demo.getByRole("region", "customers table");
	const grid = table.getByRole("table", "Rows of customers");
	await expect(
		grid.getByRole("cell", physicalId(FEATURED_CUSTOMER.id), { exact: true }),
	).toBeVisible();
	await expect(grid.getByRole("row")).toHaveCount(2);

	await demo.getByRole("button", "Back to customer").tap();
	await expect(table).toBeHidden();
	await expect(demo.getByRole("button", "More actions")).toBeVisible();
});

test("the webhook demo retries the failed delivery", async ({
	app,
	screen,
}) => {
	await app.open("/studio");
	const demo = screen.getByRole("region", "Webhook delivery demo");
	const detail = demo.getByRole("region", FAILED_DELIVERY.eventType, {
		exact: true,
	});
	await expect(detail.getByText("Failed", { exact: true })).toBeVisible();
	await expect(detail.getByText("500", { exact: true })).toBeVisible();

	await detail.getByRole("button", "Retry delivery").tap();
	const confirm = screen.getByRole("alertdialog", "Retry this delivery?");
	await confirm.getByRole("button", "Retry delivery").tap();
	await expect(confirm).toBeHidden();

	await expect(detail.getByText("Succeeded", { exact: true })).toBeVisible();
	await expect(detail.getByText("200", { exact: true })).toBeVisible();
	await expect(detail.getByRole("button", "Retry delivery")).toHaveCount(0);
});

test("the SQL demo runs a query and explains it", async ({ app, screen }) => {
	await app.open("/studio");
	const demo = screen.getByRole("region", "SQL console demo");
	const query = SAVED_QUERIES[1];
	if (!query) throw new Error("the fixture has no second saved query");
	const explain = SAVED_QUERIES.find(
		({ label }) => label === "Explain failed deliveries",
	);
	if (!explain?.plan) throw new Error("the fixture has no EXPLAIN query");

	await demo.getByRole("button", query.label).tap();
	await demo.getByRole("button", "Run query").tap();
	await expect(
		demo
			.getByRole("table", `${query.label} results`, { exact: true })
			.getByRole("row"),
	).toHaveCount(query.rows.length + 1);

	await demo.getByRole("button", explain.label).tap();
	await demo.getByRole("button", "Run query").tap();
	const plan = demo.getByRole("tree", "Query plan");
	await expect(plan).toBeVisible();
	await expect(
		plan.getByText(explain.plan.label, { exact: true }),
	).toBeVisible();
});

test("the usage demo records an event and the billable figure rises", async ({
	app,
	screen,
}) => {
	await app.open("/studio");
	const demo = screen.getByRole("region", "Usage meter demo");
	const billable = demo.getByRole("group", "Billable");
	await expect(billable).toBeVisible();
	const before = quantity(await billable.textContent());

	await demo.getByRole("button", "Record usage event").tap();
	const dialog = screen.getByRole("dialog", "Record usage event");
	await dialog.getByRole("button", "Record event").tap();
	await expect(dialog).toBeHidden();

	await expect
		.poll(async () => quantity(await billable.textContent()))
		.toBeGreaterThan(before);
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

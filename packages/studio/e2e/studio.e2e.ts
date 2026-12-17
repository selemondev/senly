import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import { pairingFragment } from "./support";

test("the local UI refuses to load data without a pairing token", async ({
	app,
	screen,
}) => {
	await app.open("/");
	await expect(
		screen.getByRole("heading", "Pair with a local connector"),
	).toBeVisible();
});

test("a paired session lists seeded events", async ({ app, screen }) => {
	await app.open(`/${pairingFragment()}`);
	await screen.getByRole("button", "Operations").tap();
	await screen.getByRole("link", "Events").tap();
	await expect(screen.getByRole("heading", "Events")).toBeVisible();
	const typeFilter = screen.getByRole("textbox", "Filter events by type");
	await typeFilter.fill("payment_intent.failed");
	await typeFilter.press("Enter");
	await expect(screen.getByText("payment_intent.failed").first()).toBeVisible({
		timeout: 15_000,
	});
});

test("the SQL console rejects billing writes without offering confirmation", async ({
	app,
	screen,
}) => {
	const sql = encodeURIComponent(
		"UPDATE payment_intents SET amount = 1 WHERE false",
	);
	await app.open(`/database/console?sql=${sql}${pairingFragment()}`);
	await expect(screen.getByText("payment_intents").first()).toBeVisible();
	await screen.getByRole("button", "Run").tap();
	await expect(
		screen.getByRole("heading", "The SQL console is read-only"),
	).toBeVisible();
	await expect(
		screen.getByText("Use a Studio billing action", { exact: false }),
	).toBeVisible();
});

test("the schema diagram follows a foreign key to the referenced table", async ({
	app,
	screen,
}) => {
	await app.open(
		`/database/schema/map?schema=public&focus=invoices${pairingFragment()}`,
	);
	await expect(screen.getByRole("heading", "public.invoices")).toBeVisible();
	await expect(screen.getByText("amount_paid")).toBeVisible();
	await screen.getByRole("checkbox", "Keys only").tap();
	await expect(screen.getByText("amount_paid")).toHaveCount(0);
	await expect(screen.getByText("customer_id").first()).toBeVisible();
	await screen.getByRole("link", "customers", { exact: true }).tap();
	await expect(screen.getByRole("heading", "public.customers")).toBeVisible();
	await screen.getByRole("link", "View structure").tap();
	await expect(screen.getByRole("heading", "Columns")).toBeVisible();
	await screen.getByRole("link", "View schema diagram").tap();
	await expect(screen.getByRole("heading", "public.customers")).toBeVisible();
});

test("the canvas keeps invoice relationships when columns expand and opens the selected diagram", async ({
	app,
	screen,
}) => {
	await app.open(
		`/database/schema/map?schema=public&focus=invoices${pairingFragment()}`,
	);
	await screen.getByRole("link", "Open canvas").tap();
	await expect(screen.getByRole("heading", "Schema canvas")).toBeVisible();
	const invoice = screen.getByRole("group", "public.invoices", { exact: true });
	await invoice.getByRole("button", "more columns", { exact: false }).tap();
	await expect(invoice.getByText("amount_paid")).toBeAttached();
	await expect(
		screen.getByRole(
			"img",
			"public.invoices.customer_id references public.customers.id",
		),
	).toBeAttached();
	await screen.getByRole("button", "Reset layout").tap();
	await expect(invoice.getByText("amount_paid")).toHaveCount(0);
	await screen.getByRole("link", "View diagram").tap();
	await expect(screen.getByRole("heading", "public.invoices")).toBeVisible();
});

test("invoice collection keeps the due date optional", async ({
	app,
	screen,
}) => {
	await app.open(`/invoices${pairingFragment()}`);
	await screen.getByRole("button", "Create invoice").tap();
	const method = screen.getByRole("combobox", "Collection method");
	await expect(method).toHaveText("Email invoice without a due date");
	await method.tap();
	await screen
		.getByRole("option", "Email invoice with a due date", { exact: true })
		.tap();
	await expect(
		screen.getByText("Days until due", { exact: false }).first(),
	).toBeVisible();
});

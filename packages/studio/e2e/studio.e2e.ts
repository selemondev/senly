import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import { pairingFragment } from "./support";

test("settings shows payment providers without offering a real balance for a test clock", async ({
	app,
	screen,
}) => {
	await app.open(`/payouts${pairingFragment()}`);
	await screen.getByRole("button", "Settings").tap();
	await screen.getByRole("button", /^Payment providers/).tap();
	const dialog = screen.getByRole("dialog", "Payment providers");
	await dialog.getByRole("button", /^M-PESA Test clock only/).tap();
	await expect(dialog.getByText("Registration daraja")).toBeVisible();
	await expect(dialog.getByText("Simulated")).toBeVisible();
	await expect(dialog.getByText("Test clock payouts")).toBeVisible();
	await expect(dialog.getByRole("button", "Refresh balance")).toHaveCount(0);
});
test("a simulated phone provider appears only after choosing a test clock customer", async ({
	app,
	screen,
}) => {
	await app.open(`/payment-methods${pairingFragment()}`);
	await screen.getByRole("button", "Add payment method").tap();
	const sheet = screen.getByRole("dialog", "Add payment method");
	await expect(
		sheet.getByText("Select a test clock customer to see available networks."),
	).toBeVisible();
	await expect(sheet.getByRole("textbox", "Phone number")).toHaveCount(0);
	await sheet.getByRole("combobox", /^Customer/).fill("Maya Lawson");
	await screen.getByRole("option", /^Maya Lawson/).tap();
	await expect(sheet.getByText("M-PESA")).toBeVisible();
	await expect(sheet.getByRole("textbox", "Phone number")).toBeVisible();
});
test("a test clock payout shows the reviewed phone and enforces the provider increment", async ({
	app,
	screen,
}) => {
	await app.open(`/payouts${pairingFragment()}`);
	await screen.getByRole("button", "Create payout").tap();
	const sheet = screen.getByRole("dialog", "Create payout");
	await sheet.getByRole("combobox", /^Customer/).fill("Maya Lawson");
	await screen.getByRole("option", /^Maya Lawson/).tap();
	await expect(sheet.getByText(/Test clock · M-PESA · \+254/)).toBeVisible();
	await sheet.getByRole("textbox", "Amount").fill("12.50");
	await sheet.getByRole("button", "Create payout").tap();
	await expect(sheet.getByText("Enter a multiple of KES 1.00")).toBeVisible();
});
test("an unconfigured payout cannot be processed but can still be cancelled", async ({
	app,
	screen,
}) => {
	await app.open(`/payouts?status=PENDING${pairingFragment()}`);
	await screen.getByRole("table", "Payouts").getByRole("link").first().tap();
	await expect(screen.getByRole("button", /^Process payout/)).toHaveAttribute(
		"aria-disabled",
		"true",
	);
	await screen.getByRole("button", "More payout actions").tap();
	await screen.getByRole("menuitem", /^Cancel payout/).tap();
	await expect(screen.getByRole("alertdialog")).toBeVisible();
});
test("a settled payment without a configured provider cannot start a refund", async ({
	app,
	screen,
}) => {
	await app.open(`/payment-intents?q=ws_CO_2600000${pairingFragment()}`);
	await screen
		.getByRole("table", "Payment intents")
		.getByRole("link")
		.first()
		.tap();
	await expect(screen.getByRole("button", /^Refund/)).toHaveAttribute(
		"aria-disabled",
		"true",
	);
});

test("a failed payout keeps its processed callback and provider code", async ({
	app,
	screen,
}) => {
	await app.open(`/payouts?status=FAILED${pairingFragment()}`);
	await screen.getByRole("table", "Payouts").getByRole("link").first().tap();
	const callbacks = screen.getByRole("table", "Callbacks");
	await expect(callbacks.getByText("Processed")).toBeVisible();
	await expect(callbacks.getByText("2001")).toBeVisible();
});

test("a hosted transaction keeps its flow from the list through the ledger", async ({
	app,
	screen,
}) => {
	await app.open(
		`/transactions?status=PENDING&columns=amount,status,provider,channel${pairingFragment()}`,
	);
	const table = screen.getByRole("table", "Transactions");
	await expect(table.getByText("Hosted checkout")).toBeVisible();
	await table.getByRole("link", "$25").tap();
	await expect(screen.getByRole("heading", "Ledger entries")).toBeVisible();
	await expect(screen.getByText("Paystack")).toBeVisible();
	await expect(screen.getByText("Hosted checkout")).toBeVisible();
	await expect(
		screen.getByRole("button", "Copy provider reference studio-hosted-001"),
	).toBeVisible();
});

test("a hosted payment exposes its provider reference from the intent list", async ({
	app,
	screen,
}) => {
	await app.open(`/payment-intents?q=studio-hosted-001${pairingFragment()}`);
	await screen
		.getByRole("table", "Payment intents")
		.getByRole("link")
		.first()
		.tap();
	await expect(
		screen.getByRole("heading", "Provider references"),
	).toBeVisible();
	await expect(screen.getByText("Paystack").first()).toBeVisible();
	const transactions = screen.getByRole("table", "Transactions");
	await expect(transactions.getByText("Hosted checkout")).toBeVisible();
	await expect(transactions.getByText("Paystack")).toBeVisible();
	await expect(
		screen.getByRole("button", "Copy provider reference studio-hosted-001"),
	).toBeVisible();
});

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
	const days = screen.getByRole("textbox", "Days until due");
	await expect(days).toHaveValue("");
	await expect(
		screen.getByText("Leave blank for due on receipt"),
	).toBeVisible();
	await days.fill("14");
	await expect(days).toHaveValue("14");
	await days.fill("");
	await expect(days).toHaveValue("");
});

test("fixed discounts reject fractional yen before submission", async ({
	app,
	screen,
}) => {
	await app.open(`/discounts${pairingFragment()}`);
	await screen.getByRole("button", "Create discount").tap();
	const dialog = screen.getByRole("dialog", "Create discount");
	await dialog.getByRole("combobox", "Type").tap();
	await screen.getByRole("option", "Fixed amount").tap();
	await dialog.getByRole("combobox", "Currency").tap();
	await screen.getByRole("option", "JPY").tap();
	await dialog.getByRole("textbox", "Amount off (JPY)").fill("1.50");
	await dialog.getByRole("button", "Create discount").tap();
	await expect(
		dialog.getByText("Enter a whole amount, like 1,500"),
	).toBeVisible();
});

test("percentage discounts show each redemption in its own currency", async ({
	app,
	screen,
	browser,
}) => {
	await app.open(`/discounts${pairingFragment()}`);
	await screen.getByRole("link", "Partner rate").tap();
	const table = screen.getByRole("table", "Redemptions");
	await expect(table.getByRole("cell", "KES 3,600")).toBeVisible();
	await table.getByRole("button", "Sort by Discount currency").tap();
	await expect(browser).toHaveURL(/redemptions_sort=-?currency/);
	await browser.setViewport({ width: 390, height: 844 });
	await expect(table.getByRole("columnheader").nth(2)).toBeHidden();
	await expect(table.getByRole("cell", "KES 3,600")).toBeVisible();
	const overflow = await browser.evaluate(() => {
		const element = document.querySelector('table[aria-label="Redemptions"]');
		const wrapper = element?.parentElement;
		if (!wrapper) throw new Error("Missing redemptions table");
		return wrapper.scrollWidth - wrapper.clientWidth;
	});
	expect(Number(overflow)).toBeLessThanOrEqual(0);
});

import { describe, test } from "@e2e-dev/web";
import { expect } from "e2e";
import type { Locator, Screen } from "e2e";

import { pairingFragment } from "./support";

const STATUS = 2;
const NETWORK = 3;

const columnIndex = async (screen: Screen, header: string): Promise<number> => {
	const headers = await screen
		.getByRole("table", "Receipts")
		.getByRole("columnheader")
		.all();
	for (let index = 0; index < headers.length; index += 1) {
		if (((await headers[index]!.textContent()) ?? "").trim() === header) {
			return index;
		}
	}
	throw new Error(`Receipts table missing column "${header}"`);
};

const bodyRows = (screen: Screen): Locator =>
	screen
		.getByRole("table", "Receipts")
		.getByRole("rowgroup")
		.nth(1)
		.getByRole("row");

const cellTexts = async (rows: Locator, column: number): Promise<string[]> =>
	Promise.all(
		(await rows.all()).map(
			async (row) =>
				(await row.getByRole("cell").nth(column).textContent()) ?? "",
		),
	);

describe("receipts", { tags: ["receipts"] }, () => {
	test("the Receipts nav opens the list, led by the ID, Receipt, Status and Network columns", async ({
		app,
		screen,
		browser,
	}) => {
		await app.open(`/${pairingFragment()}`);
		const sidebar = screen.getByRole("complementary");
		const api = sidebar.getByRole("button", "API");
		await expect(api).toBeVisible({ timeout: 15_000 });
		if ((await api.getAttribute("aria-expanded")) !== "true") {
			await api.tap();
		}
		await sidebar.getByRole("link", "Receipts").tap();
		await expect(browser).toHaveURL(/\/receipts(\?[^/]*)?$/);
		await expect(
			screen.getByRole("heading", "Receipts", { level: 1 }),
		).toBeVisible();

		const headers = screen
			.getByRole("table", "Receipts")
			.getByRole("columnheader");
		await expect(headers.nth(0)).toHaveText("ID");
		await expect(headers.nth(1)).toHaveText("Receipt");
		await expect(headers.nth(2)).toHaveText("Status");
		await expect(headers.nth(3)).toHaveText("Network");
	});

	test("the Unmatched filter lists exactly the two fixture strays", async ({
		app,
		screen,
		browser,
	}) => {
		await app.open(`/receipts${pairingFragment()}`);
		await screen.getByRole("combobox", "Filter by status").tap();
		await screen.getByRole("option", "Unmatched").tap();
		await expect(browser).toHaveURL(/[?&]match=unmatched(&|$)/);
		await expect(screen.getByRole("combobox", "Filter by status")).toHaveText(
			"Unmatched",
		);

		const accountColumn = await columnIndex(screen, "Account number");
		const rows = bodyRows(screen);
		await expect
			.poll(async () => (await cellTexts(rows, accountColumn)).sort(), {
				timeout: 15_000,
			})
			.toEqual(["ACME", "INV 1O17"]);
		expect(await cellTexts(rows, STATUS)).toEqual(["Unmatched", "Unmatched"]);
		for (const network of await cellTexts(rows, NETWORK)) {
			expect(network.trim()).toMatch(/m-?pesa/i);
		}
	});

	test("the ACME receipt opens on its unmatched note", async ({
		app,
		screen,
		browser,
	}) => {
		await app.open(`/receipts?match=unmatched${pairingFragment()}`);
		const row = screen
			.getByRole("table", "Receipts")
			.getByRole("row", /\bACME\b/);
		await expect(row).toBeVisible({ timeout: 15_000 });
		await row.getByRole("cell").nth(1).getByRole("link").tap();

		await expect(browser).toHaveURL(/\/receipts\/[0-9a-f-]{36}$/);
		await expect(screen.getByRole("heading", "Matched to")).toBeVisible({
			timeout: 15_000,
		});
		await expect(
			screen.getByText("No invoice or payment intent claims this receipt."),
		).toBeVisible();
	});

	test("searching INV-1082 lists its matched receipt, linked to that invoice", async ({
		app,
		screen,
		browser,
	}) => {
		await app.open(`/receipts${pairingFragment()}`);
		const box = screen.getByRole(
			"textbox",
			"Search receipts by receipt number, account, phone or name",
		);
		await box.fill("INV-1082");
		await box.press("Enter");
		await expect(browser).toHaveURL(/[?&]q=INV-1082(&|$)/);

		const accountColumn = await columnIndex(screen, "Account number");
		const rows = bodyRows(screen);
		await expect
			.poll(async () => cellTexts(rows, accountColumn), { timeout: 15_000 })
			.toEqual(["INV-1082"]);
		const row = rows.first();
		await expect(row.getByRole("cell").nth(STATUS)).toHaveText("Matched");
		await expect(row.getByRole("cell").nth(NETWORK)).toHaveText(/m-?pesa/i);

		const invoicePath = "/invoices/in_019b76a3-b980-7051-9de9-6fc03c3390e8";
		const invoice = row.getByRole("link", "INV-1082");
		await expect(invoice).toHaveAttribute("href", invoicePath);
		await invoice.tap();
		await expect(browser).toHaveURL(invoicePath);
		await expect(browser).toHaveTitle(/INV-1082/, { timeout: 15_000 });
	});
});

import { describe, test } from "@e2e-dev/web";
import { expect } from "e2e";
import type { Locator, Screen } from "e2e";

import { pairingFragment } from "./support";

const RECEIPTS_WITH_ACCOUNTS =
	"/receipts?columns=receiptNumber,status,network,accountNumber,invoice";
const STATUS = 1;
const NETWORK = 2;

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
	test("the Receipts nav opens the list, led by the Receipt, Status and Network columns", async ({
		app,
		screen,
		browser,
	}) => {
		await app.open(`/${pairingFragment()}`);
		const sidebar = screen.getByRole("complementary");
		const section = sidebar.getByRole("button", "Payments");
		await expect(section).toBeVisible({ timeout: 15_000 });
		if ((await section.getAttribute("aria-expanded")) !== "true") {
			await section.tap();
		}
		await sidebar.getByRole("link", "Receipts").tap();
		await expect(browser).toHaveURL(/\/receipts(\?[^/]*)?$/);
		await expect(
			screen.getByRole("heading", "Receipts", { level: 1 }),
		).toBeVisible();

		const headers = screen
			.getByRole("table", "Receipts")
			.getByRole("columnheader");
		await expect(headers.nth(0)).toHaveText("Receipt");
		await expect(headers.nth(1)).toHaveText("Status");
		await expect(headers.nth(2)).toHaveText("Network");
		const headerTexts = await Promise.all(
			(await headers.all()).map(async (header) =>
				((await header.textContent()) ?? "").trim(),
			),
		);
		expect(headerTexts).toContain("Receipt");
		expect(headerTexts.some((text) => /m-?pesa receipt/i.test(text))).toBe(
			false,
		);
	});

	test("the Unmatched filter lists exactly the two fixture strays", async ({
		app,
		screen,
		browser,
	}) => {
		await app.open(`${RECEIPTS_WITH_ACCOUNTS}${pairingFragment()}`);
		await screen.getByRole("button", /^Status(?:$|:)/).tap();
		await screen.getByRole("menuitemcheckbox", /^Unmatched/).tap();
		await browser.keyboard.press("Escape");
		await expect(browser).toHaveURL(/[?&]match=unmatched(&|$)/);
		await expect(
			screen.getByRole("button", /^Status(?:$|:)/),
		).toHaveAccessibleName("Status: Unmatched");

		const accountColumn = await columnIndex(screen, "Account number");
		const rows = bodyRows(screen);
		await expect
			.poll(async () => (await cellTexts(rows, accountColumn)).sort(), {
				timeout: 15_000,
			})
			.toEqual(["ACME", "INV 1O17"]);
		for (const status of await cellTexts(rows, STATUS)) {
			expect(status.trim()).toMatch(/^Unmatched\b/);
		}
		for (const network of await cellTexts(rows, NETWORK)) {
			expect(network.trim()).toMatch(/m-?pesa/i);
		}
	});

	test("the ACME receipt opens on its unmatched banner and resolve card", async ({
		app,
		screen,
		browser,
	}) => {
		await app.open(
			`${RECEIPTS_WITH_ACCOUNTS}&match=unmatched${pairingFragment()}`,
		);
		const row = screen
			.getByRole("table", "Receipts")
			.getByRole("row", /\bACME\b/);
		await expect(row).toBeVisible({ timeout: 15_000 });
		await row.getByRole("cell").nth(0).getByRole("link").tap();

		await expect(browser).toHaveURL(/\/receipts\/[0-9a-f-]{36}$/);
		await expect(screen.getByRole("heading", "Resolve receipt")).toBeVisible({
			timeout: 15_000,
		});
		await expect(
			screen.getByText(/Resolving a receipt cannot be undone/i),
		).toBeVisible();
	});

	test("a review receipt with a claimed payer reads Claimed, not proven and shows its shortfall and chain facts", async ({
		app,
		screen,
		browser,
	}) => {
		await app.open(
			`${RECEIPTS_WITH_ACCOUNTS}&match=needs_review${pairingFragment()}`,
		);
		const row = screen
			.getByRole("table", "Receipts")
			.getByRole("row", /\bUSD-REVIEW-770\b/);
		await expect(row).toBeVisible({ timeout: 15_000 });
		await row.getByRole("cell").nth(0).getByRole("link").tap();

		await expect(browser).toHaveURL(/\/receipts\/[0-9a-f-]{36}$/);
		await expect(
			screen.getByRole("heading", /Hinting attempts \(1\)/),
		).toBeVisible({ timeout: 15_000 });
		const hinting = screen.getByTestId("receipt-hinting-attempts");
		await expect(hinting.getByText("Claimed, not proven")).toBeVisible();
		await expect(hinting.getByText(/Short by 0\.05 USDC/)).toBeVisible();
		await expect(hinting.getByText("Chain sender")).toBeVisible();
		await expect(
			hinting.getByText(/\+1m 0s vs attempt creation/),
		).toBeVisible();
		await expect(hinting.getByText("7.70 USDC")).toBeVisible();
	});

	test("searching INV-1082 lists its matched receipt, linked to that invoice", async ({
		app,
		screen,
		browser,
	}) => {
		await app.open(`${RECEIPTS_WITH_ACCOUNTS}${pairingFragment()}`);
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
		const emails = screen.getByRole("table", "Recent email deliveries");
		await expect(
			emails.getByRole("row", /Payment receipt.*Mailbox not found.*Bounced/),
		).toBeVisible();
		await expect(emails.getByRole("row", /Invoice.*Delivered/)).toBeVisible();
		await screen.getByRole("button", "Refresh email deliveries").tap();
		await expect(
			emails.getByRole("row", /Payment receipt.*Bounced/),
		).toBeVisible();
	});
});

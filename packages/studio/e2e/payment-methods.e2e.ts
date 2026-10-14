// Prerequisite: the fixture containers up and seeded; the seed deletes two loose methods, +254730219993 and +254730293324.
import { describe, test } from "@e2e-dev/web";
import { expect } from "e2e";
import type { Locator, Screen } from "e2e";

import { pairingFragment } from "./support";

// Columns in order: ID, Phone number, Status, Customer, Provider, Last used, Created.
const PHONE = 1;
const STATUS = 2;
const CUSTOMER = 3;

const SEEDED_DELETED = ["+254730219993", "+254730293324"];

const bodyRows = (screen: Screen): Locator =>
	screen
		.getByRole("table", "Payment methods")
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

const escapeRegExp = (text: string): string =>
	text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

describe("payment methods", { tags: ["payment-methods"] }, () => {
	test("the Payment methods nav opens the list, led by ID, Phone number and Status, with Default as an outline badge", async ({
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
		await sidebar.getByRole("link", "Payment methods").tap();
		await expect(browser).toHaveURL(/\/payment-methods(\?[^/]*)?$/);
		await expect(
			screen.getByRole("heading", "Payment methods", { level: 1 }),
		).toBeVisible();
		await expect(screen.getByRole("combobox", "Filter by status")).toHaveText(
			"All live",
		);

		const headers = screen
			.getByRole("table", "Payment methods")
			.getByRole("columnheader");
		await expect(headers).toHaveText([
			"ID",
			"Phone number",
			"Status",
			"Customer",
			"Provider",
			"Last used",
			"Created",
		]);

		const row = screen
			.getByRole("table", "Payment methods")
			.getByRole("row", /\bDefault\b/)
			.first();
		await expect(row).toBeVisible({ timeout: 15_000 });
		await expect(row.getByRole("cell").nth(0)).toContainText(/^pm_/);
		await expect(
			row.getByRole("cell").nth(PHONE).getByRole("link"),
		).toContainText(/^\+254\d{9}$/);
		await expect(row.getByText("Default")).toHaveAttribute(
			"data-variant",
			"outline",
		);
		const status = row.getByRole("cell").nth(STATUS).getByText("Attached");
		await expect(status).toHaveAttribute("data-tone", "positive");
	});

	test("the Deleted filter lists the seeded deleted methods and nothing live", async ({
		app,
		screen,
		browser,
	}) => {
		await app.open(`/payment-methods${pairingFragment()}`);
		await screen.getByRole("combobox", "Filter by status").tap();
		await screen.getByRole("option", "Deleted").tap();
		await expect(browser).toHaveURL(/[?&]state=deleted(&|$)/);
		await expect(screen.getByRole("combobox", "Filter by status")).toHaveText(
			"Deleted",
		);

		const rows = bodyRows(screen);
		await expect
			.poll(
				async () =>
					(await cellTexts(rows, PHONE))
						.filter((phone) => SEEDED_DELETED.includes(phone))
						.sort(),
				{ timeout: 15_000 },
			)
			.toEqual(SEEDED_DELETED);
		expect([...new Set(await cellTexts(rows, STATUS))]).toEqual(["Deleted"]);
		await expect(
			rows.first().getByRole("cell").nth(STATUS).getByText("Deleted"),
		).toHaveAttribute("data-tone", "neutral");
	});

	test("searching a phone number in local 07 form narrows the list to that line", async ({
		app,
		screen,
		browser,
	}) => {
		await app.open(`/payment-methods${pairingFragment()}`);
		const rows = bodyRows(screen);
		const firstLink = rows
			.first()
			.getByRole("cell")
			.nth(PHONE)
			.getByRole("link");
		await expect(firstLink).toBeVisible({ timeout: 15_000 });
		const phone = (await firstLink.textContent()) ?? "";
		expect(phone).toMatch(/^\+254\d{9}$/);
		const before = await rows.count();

		// The lane matches +2547… numbers by their local digits, so 07… finds them.
		const digits = phone.slice("+254".length);
		const term = `0${digits}`;
		const box = screen.getByRole("textbox", "Search phone number");
		await box.fill(term);
		await box.press("Enter");
		await expect(browser).toHaveURL(new RegExp(`[?&]q=${term}(&|$)`));

		await expect
			.poll(
				async () => {
					const phones = await cellTexts(rows, PHONE);
					return (
						phones.length > 0 && phones.every((text) => text.includes(digits))
					);
				},
				{ timeout: 15_000 },
			)
			.toBe(true);
		await expect(
			screen.getByRole("table", "Payment methods").getByRole("link", phone),
		).toBeVisible();
		expect(await rows.count()).toBeLessThan(before);
	});

	test("a detached method offers Attach to customer and a red Delete in its menu", async ({
		app,
		screen,
		browser,
	}) => {
		await app.open(`/payment-methods?state=detached${pairingFragment()}`);
		const link = bodyRows(screen)
			.first()
			.getByRole("cell")
			.nth(PHONE)
			.getByRole("link");
		await expect(link).toBeVisible({ timeout: 15_000 });
		const phone = (await link.textContent()) ?? "";
		await link.tap();

		await expect(browser).toHaveURL(/\/payment-methods\/pm_[0-9a-f-]{36}$/);
		await expect(screen.getByRole("heading", phone, { level: 1 })).toBeVisible({
			timeout: 15_000,
		});
		await expect(screen.getByText("Detached")).toHaveAttribute(
			"data-tone",
			"neutral",
		);

		const attach = screen.getByRole("button", `Attach ${phone} to a customer`);
		await expect(attach).toBeEnabled();
		await expect(attach).toHaveAttribute("data-variant", "outline");
		await expect(screen.getByRole("button", `Detach ${phone}`)).toHaveCount(0);
		await expect(
			screen.getByRole("button", `Make ${phone} the default payment method`),
		).toHaveCount(0);

		await screen.getByRole("button", "More payment method actions").tap();
		const remove = screen.getByRole("menuitem", "Delete payment method…");
		await expect(remove).toBeEnabled();
		await expect(remove).toHaveAttribute("data-variant", "destructive");
		await expect(browser).toHaveClass(
			remove,
			/\bsenly-menu__item--destructive\b/,
		);
		await expect(
			screen.getByRole("menuitem", "Open in database"),
		).toHaveAttribute("data-variant", "default");
	});

	test("a customer's Payment methods card links to its default method", async ({
		app,
		screen,
		browser,
	}) => {
		await app.open(`/payment-methods?state=default${pairingFragment()}`);
		const row = bodyRows(screen).first();
		const methodLink = row.getByRole("cell").nth(PHONE).getByRole("link");
		await expect(methodLink).toBeVisible({ timeout: 15_000 });
		const phone = (await methodLink.textContent()) ?? "";
		const methodPath = (await methodLink.getAttribute("href")) ?? "";
		expect(methodPath).toMatch(/^\/payment-methods\/pm_[0-9a-f-]{36}$/);
		const customerLink = row.getByRole("cell").nth(CUSTOMER).getByRole("link");
		const customerName = (await customerLink.textContent()) ?? "";
		await customerLink.tap();

		await expect(browser).toHaveURL(/\/customers\/cus_[0-9a-f-]{36}$/);
		await expect(
			screen.getByRole("heading", customerName, { level: 1 }),
		).toBeVisible({ timeout: 15_000 });

		const card = screen.getByRole("table", "Payment methods");
		await expect(card.getByRole("columnheader").first()).toHaveText(
			"Phone number",
		);
		const cardRow = card.getByRole("row", new RegExp(escapeRegExp(phone)));
		await expect(cardRow.getByText("Default")).toHaveAttribute(
			"data-variant",
			"outline",
		);
		const cardLink = cardRow.getByRole("link", phone);
		await expect(cardLink).toHaveAttribute("href", methodPath);
		await cardLink.tap();
		await expect(browser).toHaveURL(methodPath);
		await expect(screen.getByRole("heading", phone, { level: 1 })).toBeVisible({
			timeout: 15_000,
		});
	});

	test("at 390px wide the list keeps ID, Phone number and Status on screen without page overflow", async ({
		app,
		screen,
		browser,
	}) => {
		await browser.setViewport({ width: 390, height: 844 });
		await app.open(`/payment-methods${pairingFragment()}`);
		const headers = screen
			.getByRole("table", "Payment methods")
			.getByRole("columnheader");
		const row = bodyRows(screen).first();
		await expect(
			row.getByRole("cell").nth(PHONE).getByRole("link"),
		).toBeVisible({ timeout: 15_000 });

		for (const [index, name] of ["ID", "Phone number", "Status"].entries()) {
			await expect(headers.nth(index)).toHaveText(name);
			await expect(headers.nth(index)).toBeVisible();
			await expect(row.getByRole("cell").nth(index)).toBeVisible();
		}
		await expect(headers.nth(CUSTOMER)).toBeHidden();

		const overflow = Number(
			await browser.evaluate(
				() => document.documentElement.scrollWidth - window.innerWidth,
			),
		);
		expect(overflow).toBeLessThanOrEqual(0);
	});
});

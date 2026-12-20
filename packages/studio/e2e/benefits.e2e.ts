import { describe, test } from "@e2e-dev/web";
import { expect } from "e2e";
import type { Locator, Screen } from "e2e";

import { pairingFragment } from "./support";

const NAME = 0;
const TYPE = 2;
const STATUS = 3;

const GRANT_BENEFIT = 1;
const GRANT_STATUS = 2;

const INACTIVE_BENEFIT = "Quarterly account review";
const DELETED_BENEFIT = "Legacy reports";
const HELD_BENEFIT = "API call credits";
const STATE_CUSTOMER = "cus_019a65b2-ad80-7016-a982-539c47f6ab76";

const SEEDED_FAILURES = new Map<string, string>([
	["API call credits", "canceling statement due to lock timeout"],
	["Bulk payouts", "could not serialize access due to concurrent update"],
	[
		"Point-of-sale app licence",
		'duplicate key value violates unique constraint "license_keys_key_idx"',
	],
]);

const bodyRows = (screen: Screen, table: string): Locator =>
	screen
		.getByRole("table", table)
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

describe("benefits", { tags: ["benefits"] }, () => {
	test("the Benefits nav opens the list, with names, slugs, statuses and active grants", async ({
		app,
		screen,
		browser,
	}) => {
		await app.open(`/${pairingFragment()}`);
		const sidebar = screen.getByRole("complementary");
		const section = sidebar.getByRole("button", "Catalog");
		await expect(section).toBeVisible({ timeout: 15_000 });
		if ((await section.getAttribute("aria-expanded")) !== "true") {
			await section.tap();
		}
		await sidebar.getByRole("link", "Benefits").tap();
		await expect(browser).toHaveURL(/\/benefits(\?[^/]*)?$/);
		await expect(
			screen.getByRole("heading", "Benefits", { level: 1 }),
		).toBeVisible();
		await expect(screen.getByRole("tab", "Benefits")).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(
			screen.getByRole("button", /^Status(?:$|:)/),
		).toHaveAccessibleName("Status");

		const headers = screen
			.getByRole("table", "Benefits")
			.getByRole("columnheader");
		await expect(headers).toHaveText([
			"Name",
			"Slug",
			"Type",
			"Status",
			"Products",
			"Active grants",
			"Created",
			"ID",
			"Actions",
		]);
		const row = bodyRows(screen, "Benefits").filter({
			has: screen.getByRole("link", HELD_BENEFIT),
		});
		await expect(row).toBeVisible({ timeout: 15_000 });
		await expect(row.getByRole("button", /^Copy ID ben_/)).toBeVisible();
		await expect(row.getByRole("link", /^[1-9]\d*$/)).toHaveAttribute(
			"href",
			/^\/benefit-grants\?.*benefit=ben_/,
		);
		await expect(row.getByRole("cell").nth(TYPE)).toHaveText("Credits");
		await expect(
			row.getByRole("cell").nth(STATUS).getByText("Active"),
		).toHaveAttribute("data-tone", "positive");
		await expect(
			bodyRows(screen, "Benefits").filter({
				has: screen.getByRole("link", DELETED_BENEFIT),
			}),
		).toHaveCount(0);
	});

	test("the Inactive filter shows the retired account review and the Deleted filter shows Legacy reports", async ({
		app,
		screen,
		browser,
	}) => {
		await app.open(`/benefits${pairingFragment()}`);
		const filter = screen.getByRole("button", /^Status(?:$|:)/);
		const rows = bodyRows(screen, "Benefits");

		await filter.tap();
		await screen.getByRole("menuitemcheckbox", /^Inactive/).tap();
		await browser.keyboard.press("Escape");
		await expect(browser).toHaveURL(/[?&]state=inactive(&|$)/);
		await expect(filter).toHaveAccessibleName("Status: Inactive");
		await expect
			.poll(
				async () => (await cellTexts(rows, NAME)).includes(INACTIVE_BENEFIT),
				{ timeout: 15_000 },
			)
			.toBe(true);
		expect([...new Set(await cellTexts(rows, STATUS))]).toEqual(["Inactive"]);
		await expect(
			rows
				.filter({ has: screen.getByRole("link", INACTIVE_BENEFIT) })
				.getByRole("cell")
				.nth(STATUS)
				.getByText("Inactive"),
		).toHaveAttribute("data-tone", "neutral");

		await screen.getByRole("button", "Clear status filter").tap();
		await filter.tap();
		await screen.getByRole("menuitemcheckbox", /^Deleted/).tap();
		await browser.keyboard.press("Escape");
		await expect(browser).toHaveURL(/[?&]state=deleted(&|$)/);
		await expect(filter).toHaveAccessibleName("Status: Deleted");
		await expect
			.poll(
				async () => (await cellTexts(rows, NAME)).includes(DELETED_BENEFIT),
				{ timeout: 15_000 },
			)
			.toBe(true);
		expect([...new Set(await cellTexts(rows, STATUS))]).toEqual(["Deleted"]);
		expect((await cellTexts(rows, NAME)).includes(INACTIVE_BENEFIT)).toBe(
			false,
		);
	});

	test("the Grants tab lists grants, and the Failed filter shows only red Failed badges", async ({
		app,
		screen,
		browser,
	}) => {
		await app.open(`/benefits${pairingFragment()}`);
		await screen.getByRole("tab", "Grants").tap();
		await expect(browser).toHaveURL(/\/benefit-grants(\?[^/]*)?$/);
		await expect(
			screen.getByRole("heading", "Benefits", { level: 1 }),
		).toBeVisible();
		await expect(screen.getByRole("tab", "Grants")).toHaveAttribute(
			"aria-selected",
			"true",
		);

		const headers = screen
			.getByRole("table", "Grants")
			.getByRole("columnheader");
		await expect(headers).toHaveText([
			"Customer",
			"Benefit",
			"Status",
			"Error",
			"Actions",
		]);
		const rows = bodyRows(screen, "Grants");
		await expect(
			rows.first().getByRole("cell").nth(GRANT_BENEFIT).getByRole("link"),
		).toHaveAttribute("href", /^\/benefit-grants\/bgr_[0-9a-f-]{36}$/, {
			timeout: 15_000,
		});
		const filter = screen.getByRole("button", /^Status(?:$|:)/);
		await expect(filter).toHaveAccessibleName("Status");
		await filter.tap();
		await screen.getByRole("menuitemcheckbox", /^Failed/).tap();
		await browser.keyboard.press("Escape");
		await expect(browser).toHaveURL(/[?&]status=FAILED(&|$)/);
		await expect(filter).toHaveAccessibleName("Status: Failed");

		await expect
			.poll(async () => [...new Set(await cellTexts(rows, GRANT_STATUS))], {
				timeout: 15_000,
			})
			.toEqual(["Failed"]);
		for (const row of await rows.all()) {
			await expect(
				row.getByRole("cell").nth(GRANT_STATUS).getByText("Failed"),
			).toHaveAttribute("data-tone", "negative");
		}
		const benefits = await cellTexts(rows, GRANT_BENEFIT);
		expect(
			benefits.filter((name) => SEEDED_FAILURES.has(name)).length,
		).toBeGreaterThan(0);
	});

	test("a failed grant's detail shows the stored error in a failure note", async ({
		app,
		screen,
		browser,
	}) => {
		await app.open(`/benefit-grants?status=FAILED${pairingFragment()}`);
		const row = bodyRows(screen, "Grants").first();
		const link = row.getByRole("cell").nth(GRANT_BENEFIT).getByRole("link");
		await expect(link).toBeVisible({ timeout: 15_000 });
		const customer = (await row.getByRole("cell").first().textContent()) ?? "";
		const benefit = (await link.textContent()) ?? "";
		const error = SEEDED_FAILURES.get(benefit);
		expect(error).toBeDefined();
		await link.tap();

		await expect(browser).toHaveURL(/\/benefit-grants\/bgr_[0-9a-f-]{36}$/);
		await expect(
			screen.getByRole("heading", benefit, { level: 1 }),
		).toBeVisible({ timeout: 15_000 });
		await expect(screen.getByText("Grant failed")).toBeVisible();
		const note = await browser.evaluate(
			() => document.querySelector('[role="note"]')?.textContent ?? null,
		);
		expect(note).toContain("Grant failed");
		expect(note).toContain(error);
		await expect(screen.getByRole("link", customer)).toHaveAttribute(
			"href",
			/^\/customers\/cus_[0-9a-f-]{36}$/,
		);
	});

	test("a held benefit shows Products and Grants cards and a disabled red Delete with its reason", async ({
		app,
		screen,
		browser,
	}) => {
		await app.open(`/benefits${pairingFragment()}`);
		const link = screen
			.getByRole("table", "Benefits")
			.getByRole("link", HELD_BENEFIT);
		await expect(link).toBeVisible({ timeout: 15_000 });
		await link.tap();

		await expect(browser).toHaveURL(/\/benefits\/ben_[0-9a-f-]{36}$/);
		await expect(
			screen.getByRole("heading", HELD_BENEFIT, { level: 1 }),
		).toBeVisible({ timeout: 15_000 });

		await expect(
			screen.getByRole("heading", /^Products/, { level: 2 }),
		).toBeVisible();
		const products = screen.getByRole("table", "Products");
		await expect(products.getByRole("columnheader").first()).toHaveText(
			"Product",
		);
		await expect(
			bodyRows(screen, "Products").first().getByRole("link"),
		).toHaveAttribute("href", /^\/products\/prod_/);

		await expect(
			screen.getByRole("heading", /^Grants/, { level: 2 }),
		).toBeVisible();
		await expect(screen.getByRole("combobox", "Grants per page")).toBeVisible();
		const grants = screen.getByRole("table", "Grants");
		await expect(grants.getByRole("columnheader")).toHaveText([
			"Grant",
			"Status",
			"Customer",
			"Delivery",
			"Granted at",
		]);
		await expect(
			bodyRows(screen, "Grants")
				.first()
				.getByRole("cell")
				.nth(0)
				.getByRole("link"),
		).toHaveAttribute("href", /^\/benefit-grants\/bgr_[0-9a-f-]{36}$/);
		await screen.getByRole("button", "More benefit actions").tap();
		const remove = screen.getByRole("menuitem", /^Delete benefit…/);
		await expect(remove).toHaveAttribute("aria-disabled", "true");
		await expect(remove).toHaveAttribute("data-variant", "destructive");
		await expect(browser).toHaveClass(
			remove,
			/\bsenly-menu__item--destructive\b/,
		);
		await expect(remove).toContainText("Customers still hold this benefit.");
		await expect(remove).toHaveAccessibleName(
			"Delete benefit… — unavailable, customers still hold this benefit",
		);
		await expect(
			screen.getByRole("menuitem", "Open in database"),
		).toHaveAttribute("data-variant", "default");
	});

	test("a product's Benefits card links to the benefit it includes", async ({
		app,
		screen,
		browser,
	}) => {
		await app.open(`/benefits${pairingFragment()}`);
		const benefitLink = screen
			.getByRole("table", "Benefits")
			.getByRole("link", HELD_BENEFIT);
		await expect(benefitLink).toBeVisible({ timeout: 15_000 });
		const benefitPath = (await benefitLink.getAttribute("href")) ?? "";
		expect(benefitPath).toMatch(/^\/benefits\/ben_[0-9a-f-]{36}$/);
		await benefitLink.tap();
		await expect(browser).toHaveURL(benefitPath);

		const productLink = bodyRows(screen, "Products").first().getByRole("link");
		await expect(productLink).toBeVisible({ timeout: 15_000 });
		const productName = (await productLink.textContent()) ?? "";
		await productLink.tap();

		await expect(browser).toHaveURL(/\/products\/prod_[0-9a-f-]{36}$/);
		await expect(
			screen.getByRole("heading", productName, { level: 1 }),
		).toBeVisible({ timeout: 15_000 });
		await expect(
			screen.getByRole("heading", /^Benefits/, { level: 2 }),
		).toBeVisible();

		const card = screen.getByRole("table", "Benefits");
		await expect(card.getByRole("columnheader").first()).toHaveText("Name");
		const cardRow = card.getByRole("row").filter({
			has: screen.getByRole("link", HELD_BENEFIT),
		});
		await expect(cardRow.getByText("Credits")).toBeVisible();
		await expect(cardRow.getByText("Active")).toHaveAttribute(
			"data-tone",
			"positive",
		);
		const cardLink = cardRow.getByRole("link", HELD_BENEFIT);
		await expect(cardLink).toHaveAttribute("href", benefitPath);
		await cardLink.tap();
		await expect(browser).toHaveURL(benefitPath);
		await expect(
			screen.getByRole("heading", HELD_BENEFIT, { level: 1 }),
		).toBeVisible({ timeout: 15_000 });
	});

	test("at 390px wide the list keeps Name, Status and Actions on screen without page overflow", async ({
		app,
		screen,
		browser,
	}) => {
		await browser.setViewport({ width: 390, height: 844 });
		await app.open(`/benefits${pairingFragment()}`);
		const headers = screen
			.getByRole("table", "Benefits")
			.getByRole("columnheader");
		const row = bodyRows(screen, "Benefits").first();
		await expect(row.getByRole("cell").nth(NAME).getByRole("link")).toBeVisible(
			{ timeout: 15_000 },
		);

		for (const [index, name] of ["Name", "Status", "Actions"].entries()) {
			await expect(headers.nth(index)).toHaveText(name);
			await expect(headers.nth(index)).toBeVisible();
			await expect(row.getByRole("cell").nth(index)).toBeVisible();
		}
		await expect(headers).toHaveCount(3);

		const overflow = Number(
			await browser.evaluate(
				() => document.documentElement.scrollWidth - window.innerWidth,
			),
		);
		expect(overflow).toBeLessThanOrEqual(0);
	});

	test("a customer page lists active Benefits, with expired credits and linked accounts", async ({
		app,
		screen,
	}) => {
		await app.open(`/customers/${STATE_CUSTOMER}${pairingFragment()}`);
		await screen.getByRole("tab", "Benefits & usage").tap();
		const title = screen.getByRole("heading", /^Benefits/, {
			level: 2,
		});
		await expect(title).toBeVisible({ timeout: 15_000 });
		await expect(
			screen.getByRole("table", "Benefits").getByRole("columnheader"),
		).toHaveText(["Benefit", "Type", "Access", "Source", "Granted at"]);

		const rows = bodyRows(screen, "Benefits");
		const credits = rows.filter({
			has: screen.getByRole("link", HELD_BENEFIT),
		});
		await expect(credits.getByRole("cell").nth(1)).toHaveText("Credits");
		const balance = credits.getByRole("cell").nth(2);
		await expect(balance).toContainText(/^0 left/);
		await expect(balance.getByRole("listitem")).toContainText("Expired");
		await expect(credits.getByRole("cell").nth(3)).toContainText(/^sub_/);
		await expect(
			rows
				.filter({ has: screen.getByRole("link", "Developer community") })
				.getByRole("cell")
				.nth(2),
		).toContainText("Account linked");
	});
});

import { describe, test } from "@e2e-dev/web";
import { expect } from "e2e";
import type { Locator, Screen } from "e2e";

import { pairingFragment } from "./support";

const NAME = 1;
const TYPE = 2;
const STATUS = 3;

const GRANT_BENEFIT = 1;
const GRANT_STATUS = 2;

const INACTIVE_BENEFIT = "Quarterly account review";
const DELETED_BENEFIT = "Legacy reports";
const HELD_BENEFIT = "API call credits";
const STATE_CUSTOMER = "cus_019a65b2-ad80-7016-a982-539c47f6ab76";

const SEEDED_FAILURES: Record<string, string> = {
	"API call credits": "canceling statement due to lock timeout",
	"Bulk payouts": "could not serialize access due to concurrent update",
	"Point-of-sale app licence":
		'duplicate key value violates unique constraint "license_keys_key_idx"',
};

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
	test("the Benefits nav opens the list, led by ID, Name, Type and Status", async ({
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
		await sidebar.getByRole("link", "Benefits").tap();
		await expect(browser).toHaveURL(/\/benefits(\?[^/]*)?$/);
		await expect(
			screen.getByRole("heading", "Benefits", { level: 1 }),
		).toBeVisible();
		await expect(screen.getByRole("tab", "Benefits")).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(screen.getByRole("combobox", "Filter by status")).toHaveText(
			"All live",
		);

		const headers = screen
			.getByRole("table", "Benefits")
			.getByRole("columnheader");
		await expect(headers).toHaveText([
			"ID",
			"Name",
			"Type",
			"Status",
			"Slug",
			"Products",
			"Granted",
			"Created",
		]);

		const row = bodyRows(screen, "Benefits").filter({
			has: screen.getByRole("link", HELD_BENEFIT),
		});
		await expect(row).toBeVisible({ timeout: 15_000 });
		await expect(row.getByRole("cell").nth(0)).toContainText(/^ben_/);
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
		const filter = screen.getByRole("combobox", "Filter by status");
		const rows = bodyRows(screen, "Benefits");

		await filter.tap();
		await screen.getByRole("option", "Inactive").tap();
		await expect(browser).toHaveURL(/[?&]state=inactive(&|$)/);
		await expect(filter).toHaveText("Inactive");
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

		await filter.tap();
		await screen.getByRole("option", "Deleted").tap();
		await expect(browser).toHaveURL(/[?&]state=deleted(&|$)/);
		await expect(filter).toHaveText("Deleted");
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
			"ID",
			"Benefit",
			"Status",
			"Customer",
			"Delivery",
			"Source",
			"Granted",
			"Created",
		]);
		const rows = bodyRows(screen, "Grants");
		await expect(rows.first().getByRole("cell").nth(0)).toContainText(/^bgr_/, {
			timeout: 15_000,
		});

		const filter = screen.getByRole("combobox", "Filter by status");
		await expect(filter).toHaveText("All statuses");
		await filter.tap();
		await screen.getByRole("option", "Failed").tap();
		await expect(browser).toHaveURL(/[?&]status=FAILED(&|$)/);
		await expect(filter).toHaveText("Failed");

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
			benefits.filter((name) => name in SEEDED_FAILURES).length,
		).toBeGreaterThan(0);
	});

	test("a failed grant's detail shows the stored error in a failure note", async ({
		app,
		screen,
		browser,
	}) => {
		await app.open(`/benefit-grants?status=FAILED${pairingFragment()}`);
		const link = bodyRows(screen, "Grants")
			.first()
			.getByRole("cell")
			.nth(GRANT_BENEFIT)
			.getByRole("link");
		await expect(link).toBeVisible({ timeout: 15_000 });
		const benefit = (await link.textContent()) ?? "";
		const error = SEEDED_FAILURES[benefit];
		expect(error).toBeDefined();
		await link.tap();

		await expect(browser).toHaveURL(/\/benefit-grants\/bgr_[0-9a-f-]{36}$/);
		await expect(
			screen.getByRole("heading", benefit, { level: 1 }),
		).toBeVisible({ timeout: 15_000 });
		const note = screen.getByRole("note");
		await expect(note).toContainText("The grant failed");
		await expect(note).toContainText(error ?? "");
		await expect(screen.getByRole("link", benefit)).toHaveAttribute(
			"href",
			/^\/benefits\/ben_[0-9a-f-]{36}$/,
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
		await expect(
			screen.getByText(/^Granted [1-9][\d,]* · Pending/),
		).toBeVisible();
		const grants = screen.getByRole("table", "Grants");
		await expect(grants.getByRole("columnheader")).toHaveText([
			"Grant",
			"Status",
			"Customer",
			"Delivery",
			"Granted",
		]);
		await expect(
			bodyRows(screen, "Grants")
				.first()
				.getByRole("cell")
				.nth(0)
				.getByRole("link"),
		).toHaveAttribute("href", /^\/benefit-grants\/bgr_[0-9a-f-]{36}$/);
		await expect(screen.getByRole("link", "View all grants")).toHaveAttribute(
			"href",
			/^\/benefit-grants\?.*benefit=ben_/,
		);

		await screen.getByRole("button", "More benefit actions").tap();
		const remove = screen.getByRole("menuitem", /^Delete benefit…/);
		await expect(remove).toHaveAttribute("aria-disabled", "true");
		await expect(remove).toHaveAttribute("data-variant", "destructive");
		await expect(browser).toHaveClass(
			remove,
			/\bsenly-menu__item--destructive\b/,
		);
		await expect(remove).toContainText(
			"Customers still hold this benefit. Deactivate it instead.",
		);
		await expect(remove).toHaveAccessibleName(
			"Delete benefit… — unavailable, Customers still hold this benefit. Deactivate it instead.",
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

	test("at 390px wide the list keeps ID, Name and Status on screen without page overflow", async ({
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

		for (const [index, name] of ["ID", "Name", "Status"].entries()) {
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

	test("a customer page lists Current benefits above Benefit grants, with credits left and linked accounts", async ({
		app,
		screen,
		browser,
	}) => {
		await app.open(`/customers/${STATE_CUSTOMER}${pairingFragment()}`);
		const title = screen.getByRole("heading", /^Current benefits/, {
			level: 2,
		});
		await expect(title).toBeVisible({ timeout: 15_000 });
		await expect(
			screen.getByRole("table", "Current benefits").getByRole("columnheader"),
		).toHaveText(["Benefit", "Type", "Access", "Source", "Granted"]);

		const rows = bodyRows(screen, "Current benefits");
		const credits = rows.filter({
			has: screen.getByRole("link", HELD_BENEFIT),
		});
		await expect(credits.getByRole("cell").nth(1)).toHaveText("Credits");
		await expect(credits.getByRole("cell").nth(2)).toContainText(/^5,000 left/);
		await expect(credits.getByRole("cell").nth(3)).toContainText(/^sub_/);
		await expect(
			rows
				.filter({ has: screen.getByRole("link", "Developer community") })
				.getByRole("cell")
				.nth(2),
		).toContainText("Account linked");

		const [benefitsTop, grantsTop] = await Promise.all(
			[/^Current benefits/, /^Benefit grants/].map(async (name) =>
				Number(
					await browser.evaluate((pattern: string) => {
						const heading = [...document.querySelectorAll("h2")].find((h) =>
							new RegExp(pattern).test(h.textContent ?? ""),
						);
						return heading?.getBoundingClientRect().top ?? Number.NaN;
					}, name.source),
				),
			),
		);
		expect(benefitsTop).toBeLessThan(grantsTop);
	});
});

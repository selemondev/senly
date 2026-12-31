import { test } from "@e2e-dev/web";
import { expect } from "e2e";

const HERO = "The devtool for billing data";
const BOOT_TIMEOUT = 60_000;
const VIEWPORTS = [
	[360, 800],
	[768, 1024],
	[1440, 720],
] as const;

test("every Studio section renders", async ({ app, screen }) => {
	await app.open("/studio");
	await expect(screen.getByRole("heading", HERO, { level: 1 })).toBeVisible();
	for (const title of [
		"Customer records",
		"Webhook deliveries",
		"SQL console",
		"Schema visualizer",
		"Usage meters",
		"API Reference",
		"Studio in one command",
	]) {
		await expect(screen.getByRole("heading", title)).toBeAttached();
	}
	await expect(screen.getByRole("link", "Open full screen")).toHaveAttribute(
		"href",
		"/studio/app/index.html",
	);
	const guides = screen.getByRole("link", "Read the setup guide");
	for (const guide of [guides.first(), guides.last()]) {
		await expect(guide).toHaveAttribute("href", "/docs/studio/launch");
	}
});

test("Studio preview URLs match the images served to mobile visitors", async ({
	app,
	browser,
}) => {
	await browser.setViewport({ width: 360, height: 800 });
	await app.open("/studio");
	const previews = await browser.evaluate(async () => {
		const images = document.querySelectorAll<HTMLImageElement>(
			'img[src^="/studio/shots/"]',
		);
		return Promise.all(
			Array.from(images, async (image) => {
				image.loading = "eager";
				await image.decode();
				const url = new URL(image.currentSrc);
				const data = await (await fetch(url)).arrayBuffer();
				const hash = await crypto.subtle.digest("SHA-256", data);
				const version = Array.from(new Uint8Array(hash, 0, 6), (byte) =>
					byte.toString(16).padStart(2, "0"),
				).join("");
				return {
					path: url.pathname,
					version,
					requested: url.searchParams.get("v"),
					alt: image.alt,
				};
			}),
		);
	});
	expect(previews.map(({ path }) => path)).toEqual(
		[
			"hero",
			"customers",
			"jobs",
			"webhooks",
			"sql",
			"schema-canvas-mobile",
			"usage",
			"reference",
		].map((name) => `/studio/shots/${name}.webp`),
	);
	for (const preview of previews) {
		expect(preview.requested).toBe(preview.version);
		expect(preview.alt.length).toBeGreaterThan(0);
	}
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
	for (const [width, height] of VIEWPORTS) {
		await browser.setViewport({ width, height });
		const fits = await browser.evaluate(() => {
			const frame =
				document.querySelector<HTMLIFrameElement>("#live-demo iframe")!;
			const stage = frame.parentElement!;
			stage.scrollIntoView({ block: "center", behavior: "instant" });
			return (
				frame.clientWidth === stage.clientWidth &&
				frame.clientHeight === stage.clientHeight
			);
		});
		expect(fits).toBe(true);
		await app.screenshot("live-" + width);
	}
});

test("the full-screen demo opens on Customers and distinguishes customer actions", async ({
	app,
	screen,
	browser,
}) => {
	await app.open("/studio/app/index.html#/customers");
	await expect(
		screen.getByRole("heading", "Customers", { level: 1 }),
	).toBeVisible({ timeout: BOOT_TIMEOUT });
	await expect(browser.locator(".domain-pager__range")).toBeVisible();
	expect(
		await browser.evaluate(
			() =>
				document.querySelector(".domain-list__heading")?.textContent ?? null,
		),
	).toBe("Customers");
	await browser
		.locator("tbody tr:first-child .domain-rows__link")
		.first()
		.tap();
	const edit = screen.getByRole("button", "Edit customer", { exact: true });
	await expect(edit).toHaveAttribute("data-action-tone", "info");
	await edit.tap();
	const sheet = screen.getByRole("dialog", "Edit customer");
	const cancel = sheet.getByRole("button", "Cancel", { exact: true });
	await expect(cancel).toHaveAttribute("data-variant", "outline");
	await expect(sheet.getByRole("button", "Save customer")).toHaveAttribute(
		"data-variant",
		"default",
	);
	await cancel.tap();
	await expect(edit).toBeFocused();
	await screen.getByRole("button", "More customer actions").tap();
	await expect(
		screen.getByRole("menuitem", /^Delete customer/),
	).toHaveAttribute("data-variant", "destructive");
});

test("Customer validation focuses the first error and keeps corrections local", async ({
	app,
	screen,
	browser,
}) => {
	await browser.setViewport({ width: 360, height: 640 });
	await app.open("/studio/app/index.html#/customers");
	const create = screen.getByRole("button", "Create customer", { exact: true });
	await expect(create).toBeVisible({ timeout: BOOT_TIMEOUT });
	await create.tap();
	const form = screen.getByRole("dialog", "Create customer");
	const name = form.getByRole("textbox", /First name/);
	const email = form.getByRole("textbox", "Email");
	await expect(name).toBeFocused();
	await browser.keyboard.press("Enter");
	await expect(name).toHaveAttribute("aria-invalid", "true");
	await expect(name).toBeFocused();
	await expect(email).toHaveAttribute("aria-invalid", "true");
	expect(
		await browser.evaluate(() => {
			const fields = Array.from(
				document.querySelectorAll('form input[aria-invalid="true"]'),
			);
			return fields.map(
				(input) =>
					document.getElementById(input.getAttribute("aria-describedby") ?? "")
						?.textContent ?? null,
			);
		}),
	).toEqual(["Enter a first name.", "Enter an email address."]);
	await browser.keyboard.type("Alex");
	await form.getByRole("button", "Create customer").tap();
	await expect(email).toBeFocused();
	await browser.keyboard.type("incomplete");
	await expect(form.getByText("Enter a valid email address")).toBeVisible();
	await browser.keyboard.type("@example.org");
	await expect(form.getByText("Enter a valid email address")).toBeHidden();
	await expect(name).toHaveValue("Alex");
});

test("Customer edits stay accessible on a small screen until explicitly discarded", async ({
	app,
	screen,
	browser,
}) => {
	await browser.setViewport({ width: 320, height: 568 });
	await app.open("/studio/app/index.html#/customers");
	const create = screen.getByRole("button", "Create customer", { exact: true });
	await expect(create).toBeVisible({ timeout: BOOT_TIMEOUT });
	await create.tap();
	const form = screen.getByRole("dialog", "Create customer");
	await expect(form.getByRole("textbox", /First name/)).toBeFocused();
	await browser.keyboard.type("Sample");
	await form.getByRole("button", "Add metadata").tap();
	await expect(form.getByRole("textbox", /Metadata key/)).toBeFocused();
	expect(
		await browser.evaluate(() => {
			const field = document.activeElement?.getBoundingClientRect();
			const actions = document
				.querySelector(".customer-sheet .senly-sheet__footer")
				?.getBoundingClientRect();
			return (
				!!field &&
				!!actions &&
				field.bottom <= actions.top &&
				actions.bottom <= window.innerHeight &&
				actions.right <= window.innerWidth
			);
		}),
	).toBe(true);
	await browser.keyboard.press("Escape");
	const discard = screen.getByRole("alertdialog", "Discard unsaved changes?");
	await expect(discard.getByRole("button", "Keep editing")).toBeFocused();
	await browser.keyboard.press("Escape");
	await expect(form.getByRole("textbox", /Metadata key/)).toBeFocused();
	await browser.keyboard.press("Escape");
	await discard.getByRole("button", "Discard changes").tap();
	await expect(form).toBeHidden();
	await expect(create).toBeFocused();
});

test("Renaming a meter keeps unsaved changes when dismissed and resumed", async ({
	app,
	screen,
	browser,
}) => {
	await app.open(
		"/studio/app/index.html#/meters/mtr_0195b7ee-4280-7000-b404-2513ddc17869",
	);
	const rename = screen.getByRole("button", "Rename meter", { exact: true });
	await expect(rename).toBeVisible({ timeout: BOOT_TIMEOUT });
	await rename.tap();
	const form = screen.getByRole("dialog", "Rename meter");
	await expect(form.getByRole("textbox", "Name")).toBeFocused();
	await browser.keyboard.type(" new");
	await browser.keyboard.press("Escape");
	const discard = screen.getByRole("alertdialog", "Discard unsaved changes?");
	await discard.getByRole("button", "Keep editing").tap();
	await expect(form.getByRole("button", "Rename meter")).toBeEnabled();
	await form.getByRole("button", "Cancel").tap();
	await discard.getByRole("button", "Discard changes").tap();
	await expect(form).toBeHidden();
	await expect(rename).toBeFocused();
});

test("Webhook responses and delivery dates have separate columns", async ({
	app,
	screen,
	browser,
}) => {
	await browser.setViewport({ width: 1024, height: 768 });
	await app.open("/studio/app/index.html#/webhooks");
	const table = screen.getByRole("table", "Webhook endpoints");
	await expect(
		table.getByRole("link", "200", { exact: true }).first(),
	).toBeVisible({
		timeout: BOOT_TIMEOUT,
	});
	await expect(table.getByRole("columnheader", /^Response/)).toBeVisible();
	await expect(table.getByRole("columnheader", /^Last delivery/)).toBeVisible();
	const separate = await browser.evaluate(() => {
		const table = document.querySelector<HTMLTableElement>(
			".domain-rows__table",
		)!;
		const headers = Array.from(table.rows[0]!.cells, (cell) => cell.innerText);
		const response = headers.indexOf("Response");
		const date = headers.indexOf("Last delivery");
		return Array.from(table.tBodies[0]!.rows).some(
			(row) =>
				row.cells[response]?.innerText.trim() === "200" &&
				row.cells[date]?.querySelector("time[datetime]") != null,
		);
	});
	expect(separate).toBe(true);
	await browser.setViewport({ width: 320, height: 760 });
	await expect(table.getByRole("columnheader", /^Response/)).toBeVisible();
	expect(
		await browser.evaluate(() => {
			const container = document.querySelector(
				".domain-rows__table",
			)!.parentElement!;
			return container.scrollWidth <= container.clientWidth;
		}),
	).toBe(true);
});

test("Studio keeps active filters highlighted after the menu closes", async ({
	app,
	screen,
	browser,
}) => {
	await app.open("/studio/app/index.html#/webhooks");
	const toolbar = screen.getByRole("group", "Table controls");
	const filter = toolbar.getByRole("button", /^Status/);
	await expect(filter).toBeVisible({ timeout: BOOT_TIMEOUT });
	await expect(filter).toHaveAttribute("data-selected", "false");
	await filter.focus();
	await browser.keyboard.press("Enter");
	await expect(filter).toBeExpanded();
	await screen.getByRole("menuitemcheckbox", "Active", { exact: true }).tap();
	await browser.keyboard.press("Escape");
	await expect(filter).toBeFocused();
	await expect(filter).toHaveAttribute("data-selected", "true");
	await toolbar.getByRole("button", "Reset filters").tap();
	await expect(filter).toHaveAttribute("data-selected", "false");
	await screen.getByRole("tab", "Deliveries").tap();
	const pause = screen.getByRole("button", "Pause live deliveries");
	await expect(pause).toHaveAttribute("data-action-tone", "pause");
	await pause.tap();
	await expect(
		screen.getByRole("button", "Watch live deliveries"),
	).toHaveAttribute("data-action-tone", "success");
});

test("Invoice status selections keep the filter anchored and summarize multiple values", async ({
	app,
	browser,
	screen,
}) => {
	await browser.setViewport({ width: 1130, height: 720 });
	await app.open("/studio/app/index.html#/invoices");
	const toolbar = screen.getByRole("group", "Table controls");
	const status = toolbar.getByRole("button", /^Status/);
	await expect(status).toBeVisible({ timeout: BOOT_TIMEOUT });
	await status.tap();
	const menu = screen.getByRole("menu", "Status");
	const position = () =>
		browser.evaluate(() => {
			const trigger = document.querySelector(".facet-filter")!;
			const { x, y } = trigger.getBoundingClientRect();
			return [x, y];
		});
	const initial = await position();
	await menu.getByRole("menuitemcheckbox", /^Paid/).tap();
	await expect(status).toContainText("Paid");
	expect(await position()).toEqual(initial);
	await menu.getByRole("menuitemcheckbox", /^Past due/).tap();
	await expect(status).toContainText("Past due, Paid");
	await expect(status).toHaveAttribute("aria-label", "Status: Past due, Paid");
	expect(await position()).toEqual(initial);
	await browser.keyboard.press("Escape");
	await expect(status).toBeFocused();
	await browser.keyboard.press("Tab");
	await expect(
		toolbar.getByRole("button", "Clear status filter"),
	).toBeFocused();
	await browser.keyboard.press("Enter");
	await expect(status).toHaveAttribute("data-selected", "false");
	await expect(status).toBeFocused();
	await status.tap();
	await menu.getByRole("menuitemcheckbox", /^Paid/).tap();
	await browser.keyboard.press("Escape");
	const reset = toolbar.getByRole("button", "Reset filters");
	await reset.focus();
	await browser.keyboard.press("Enter");
	await expect(status).toHaveAttribute("data-selected", "false");
	await expect(toolbar.getByRole("textbox", /Search invoices/)).toBeFocused();
});

test("Clearing a status preserves the selected transaction type", async ({
	app,
	browser,
	screen,
}) => {
	await browser.setViewport({ width: 320, height: 760 });
	await app.open(
		"/studio/app/index.html#/transactions?type=PAYMENT&status=COMPLETED",
	);
	const toolbar = screen.getByRole("group", "Table controls");
	const type = toolbar.getByRole("button", "Type: Payment");
	await expect(type).toBeVisible({ timeout: BOOT_TIMEOUT });
	await toolbar.getByRole("button", "Clear status filter").tap();
	await expect(
		toolbar.getByRole("button", "Status", { exact: true }),
	).toBeVisible();
	await expect(type).toBeVisible();
	await expect(browser).toHaveURL(/type=PAYMENT/);
});

test("Studio job runs keep queue activity separate from table search and time filters", async ({
	app,
	browser,
	screen,
}) => {
	await app.open(
		"/studio/app/index.html#/jobs/runs?queue=senly-callback-intake&state=failed&q=ingest-callback&from=2026-12-29T01%3A00%3A00.000Z&columns=job,state",
	);
	const queue = screen.getByRole("combobox", "Filter by queue");
	await expect(queue).toBeVisible({ timeout: BOOT_TIMEOUT });
	await expect(queue).toHaveText("Callback intake");
	const state = screen.getByRole("combobox", "Filter by state");
	await state.tap();
	await expect(screen.getByRole("option", "Failed")).toBeVisible();
	await browser.keyboard.press("ArrowUp");
	const alignment = await browser.evaluate(async () => {
		const items = document.querySelectorAll('[role="option"] .domain-status');
		const check = document.querySelector(".senly-select__item-indicator");
		const selected = document.querySelector(
			'[role="option"][data-selected] .domain-status',
		);
		if (!check || !selected || !items.length)
			throw new Error("Missing status options");
		const highlighted = document.querySelector(
			'[role="option"][data-highlighted]',
		);
		if (!highlighted) throw new Error("No highlighted option");
		await Promise.all(
			highlighted.getAnimations().map((animation) => animation.finished),
		);
		const sample = document.createElement("span");
		sample.style.color = "var(--senly-color-brand-emphasis)";
		sample.style.backgroundColor = "var(--senly-color-option-hover)";
		highlighted.append(sample);
		const expected = getComputedStyle(sample);
		const brandCheck = getComputedStyle(check).color === expected.color;
		const brandHighlight =
			getComputedStyle(highlighted).backgroundColor ===
			expected.backgroundColor;
		sample.remove();
		const bounds = selected.getBoundingClientRect();
		return {
			brandCheck,
			brandHighlight,
			sameStart: Array.from(items).every(
				(item) => item.getBoundingClientRect().left === bounds.left,
			),
			checkAfterBadge: check.getBoundingClientRect().left >= bounds.right,
		};
	});
	expect(alignment).toEqual({
		sameStart: true,
		checkAfterBadge: true,
		brandCheck: true,
		brandHighlight: true,
	});
	await browser.keyboard.press("Escape");
	const toolbar = screen.getByRole("group", "Table controls");
	const search = toolbar.getByRole("textbox", /Search runs/);
	await expect(search).toHaveValue("ingest-callback");
	await expect(screen.getByRole("button", /Clear time range/)).toHaveCount(1);
	await browser.setViewport({ width: 360, height: 800 });
	await toolbar.getByRole("button", /Clear time range/).tap();
	await expect(search).toHaveValue("ingest-callback");
	await expect(queue).toHaveText("Callback intake");
	await expect(browser).not.toHaveURL(/from=/);
	await toolbar.getByRole("button", "Reset filters").tap();
	await expect(queue).toHaveText("All queues");
	await expect(search).toHaveValue("");
	await expect(browser).toHaveURL(/columns=/);
});

test("Studio invoice filters and pagination fit a narrow screen", async ({
	app,
	screen,
	browser,
}) => {
	await browser.setViewport({ width: 320, height: 760 });
	await app.open("/studio/app/index.html#/invoices");
	await expect(
		screen.getByRole("heading", "Invoices", { level: 1 }),
	).toBeVisible({ timeout: BOOT_TIMEOUT });
	await expect(
		screen.getByRole("button", "Next page", { exact: true }),
	).toBeVisible();
	const fits = await browser.evaluate(() => {
		const table = document.querySelector(".domain-rows__table")!.parentElement!;
		return (
			document.documentElement.scrollWidth <= innerWidth &&
			table.scrollWidth <= table.clientWidth
		);
	});
	expect(fits).toBe(true);
	await screen
		.getByRole("group", "Table controls")
		.getByRole("button", "Status", { exact: true })
		.tap();
	const menu = screen.getByRole("menu", "Status");
	await expect(menu.getByText("Open", { exact: true })).toHaveAttribute(
		"data-tone",
		"info",
	);
	await expect(menu.getByText("Paid", { exact: true })).toHaveAttribute(
		"data-tone",
		"positive",
	);
	const paid = menu.getByRole("menuitemcheckbox", /^Paid/);
	const number = await browser.evaluate(
		() =>
			Array.from(document.querySelectorAll('[role="menuitemcheckbox"]'))
				.find((item) => item.textContent?.startsWith("Paid"))
				?.querySelector(".facet-filter__count")?.textContent ?? "",
	);
	expect(number.length > 0).toBe(true);
	await paid.tap();
	await browser.keyboard.press("Escape");
	await expect(browser.locator(".domain-pager__range")).toContainText(
		`of ${number}`,
	);
	await expect(
		browser.locator("tbody tr:first-child .domain-status").first(),
	).toHaveAttribute("data-tone", "positive");
	await screen.getByRole("button", "Reset filters").tap();
	await screen.getByRole("button", "Next page", { exact: true }).tap();
	await expect(browser.locator(".domain-pager__page")).toContainText("Page 2");
	await screen.getByRole("button", "First page", { exact: true }).tap();
	await expect(browser.locator(".domain-pager__page")).toContainText("Page 1");
});

test("Usage Events keeps live controls and date filters usable on small screens", async ({
	app,
	browser,
	screen,
}) => {
	await browser.setViewport({ width: 320, height: 760 });
	await app.open("/studio/app/index.html#/usage-events");
	const watch = screen.getByRole("button", "Watch live usage events");
	const pause = screen.getByRole("button", "Pause live usage events");
	await expect(watch).toBeVisible({ timeout: BOOT_TIMEOUT });
	await expect(watch).toHaveAttribute("data-action-tone", "success");
	await expect(
		screen.getByRole("button", "Record usage", { exact: true }),
	).toBeVisible();
	expect(
		await browser.evaluate(() => {
			const filters = document.querySelector(".usage-events__filters")!;
			const [from, to] = filters.querySelectorAll(".usage-date-filter");
			const left = from!.getBoundingClientRect();
			const right = to!.getBoundingClientRect();
			return (
				left.top === right.top &&
				left.right < right.left &&
				right.right <= filters.getBoundingClientRect().right
			);
		}),
	).toBe(true);
	await screen.getByRole("button", "Next page", { exact: true }).tap();
	await expect(browser.locator(".domain-pager__page")).toContainText("Page 2");
	await watch.tap();
	await expect(browser.locator(".domain-pager__page")).toContainText("Page 1");
	await expect(pause).toHaveAttribute("data-action-tone", "pause");
	await pause.tap();
	await expect(watch).toBeVisible();
});

test("Studio settings switch themes from the mobile navigation", async ({
	app,
	screen,
	browser,
}) => {
	await browser.setViewport({ width: 360, height: 800 });
	await app.open("/studio/app/index.html#/customers");
	await expect(
		screen.getByRole("heading", "Customers", { level: 1 }),
	).toBeVisible({ timeout: BOOT_TIMEOUT });
	await screen.getByRole("button", "Toggle sidebar").tap();
	await screen.getByRole("button", "Settings", { exact: true }).tap();
	await screen.getByRole("button", /^Appearance/).tap();
	const previewsFit = () =>
		browser.evaluate(() => {
			const dialog = document.querySelector(
				'[role="dialog"].studio-personalization',
			);
			if (!dialog || dialog.scrollWidth > dialog.clientWidth) return false;
			const previews = dialog.querySelectorAll(".studio-theme-card__preview");
			return (
				previews.length === 3 &&
				Array.from(previews).every(
					(preview) =>
						preview.clientWidth > preview.clientHeight &&
						preview.clientWidth >= (innerWidth >= 640 ? 144 : 88),
				)
			);
		});
	expect(await previewsFit()).toBe(true);
	for (const theme of ["Dark", "Light", "System"]) {
		const button = screen.getByRole("button", theme, { exact: true });
		await button.tap();
		await expect(button).toHaveAttribute("aria-pressed", "true");
	}
	await browser.setViewport({ width: 1440, height: 900 });
	expect(await previewsFit()).toBe(true);
	await browser.setViewport({ width: 360, height: 800 });
	await browser.keyboard.press("Escape");
	await expect(screen.getByRole("button", "Toggle sidebar")).toHaveAttribute(
		"aria-expanded",
		"false",
	);
});

test("the API Reference lists the app's operations", async ({
	app,
	screen,
}) => {
	await app.open("/studio/reference/");
	const nav = screen.getByRole("navigation", "API reference");
	await expect(nav).toBeVisible({ timeout: BOOT_TIMEOUT });
	await expect(
		nav.getByText(/^[1-9]\d* operations · [1-9]\d* webhooks$/),
	).toBeVisible();
});

test("the home page links to the Studio guide", async ({
	app,
	screen,
	browser,
}) => {
	await app.open("/");
	await screen.getByRole("link", "Explore Studio").tap();
	await expect(browser).toHaveURL("/docs/studio");
	await expect(
		screen.getByRole("heading", "Studio", { level: 1 }),
	).toBeVisible();
});

for (const [width, height] of VIEWPORTS) {
	test(`Studio preview fills its window at ${width}px`, async ({
		app,
		browser,
		screen,
	}) => {
		await browser.setViewport({ width, height });
		await app.open("/studio");
		await expect(
			screen.getByRole("button", "Try the live Studio"),
		).toBeVisible();
		const dimensions = await browser.evaluate(async () => {
			const demo = document.querySelector("#live-demo")!;
			const image = demo.querySelector("img")!;
			await image.decode();
			demo.scrollIntoView({ block: "center", behavior: "instant" });
			const stage = image.parentElement!.getBoundingClientRect();
			const shot = image.getBoundingClientRect();
			return {
				overflow:
					document.documentElement.scrollWidth -
					document.documentElement.clientWidth,
				width: image.parentElement!.clientWidth,
				height: stage.height,
				covers:
					shot.left <= stage.left &&
					shot.right >= stage.right &&
					shot.top <= stage.top &&
					shot.bottom >= stage.bottom,
				windowWidth: demo.firstElementChild!.clientWidth,
			};
		});
		await app.screenshot("preview-" + width);
		expect(dimensions.overflow).toBeLessThanOrEqual(0);
		expect(dimensions.covers).toBe(true);
		expect(dimensions.width).toBe(dimensions.windowWidth);
		expect(dimensions.height).toBeGreaterThanOrEqual(320);
	});
}

test("the schema visualizer guide shows a readable diagram and canvas on phones and desktops", async ({
	app,
	browser,
}) => {
	for (const width of [390, 1440]) {
		await browser.setViewport({ width, height: 900 });
		await app.open("/docs/studio/schema-visualizer");
		const shots = await browser.evaluate(async () => {
			const images = Array.from(
				document.querySelectorAll<HTMLImageElement>("article img"),
			).filter((image) => image.clientWidth > 0);
			return Promise.all(
				images.map(async (image) => {
					image.loading = "eager";
					await image.decode();
					return {
						alt: image.alt,
						portrait: image.naturalHeight > image.naturalWidth,
						fits: image.getBoundingClientRect().right <= innerWidth,
					};
				}),
			);
		});
		expect(shots).toHaveLength(2);
		for (const shot of shots) {
			expect(shot.alt.length).toBeGreaterThan(0);
			expect(shot.portrait).toBe(width === 390);
			expect(shot.fits).toBe(true);
		}
	}
});

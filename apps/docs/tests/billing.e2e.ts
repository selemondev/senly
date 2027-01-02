import { test } from "@e2e-dev/web";
import { expect } from "e2e";

const TITLE = "Five billing models, one SDK";

const MODELS = [
	{ tab: "One-time", scene: "one-time", file: "one-time.ts" },
	{ tab: "Subscriptions", scene: "subscriptions", file: "subscriptions.ts" },
	{ tab: "Usage", scene: "usage", file: "usage.ts" },
	{ tab: "Seats", scene: "seats", file: "seats.ts" },
	{ tab: "AI agents", scene: "agents", file: "agents.ts" },
] as const;

test("clicking a billing model shows its code and its scene", async ({
	app,
	screen,
	browser,
}) => {
	await app.open("/");
	await expect(
		browser.locator('[aria-label="Billing models"] > span[style]'),
	).toBeVisible({ timeout: 15000 });
	const chapter = screen.getByRole("region", TITLE);
	const tabs = chapter.getByRole("tablist", "Billing models");
	for (const { tab, scene, file } of MODELS) {
		await tabs.getByRole("tab", tab, { exact: true }).tap();
		await expect(tabs.getByRole("tab", tab, { exact: true })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(
			browser.locator(`[data-model-scene="${scene}"][data-active]`),
		).toBeVisible();
		await expect(
			browser.locator(`[data-active] [data-scene="${scene}"]`),
		).toBeVisible();
		const source = chapter.getByRole("region", `${file} source`);
		await expect(source).toBeVisible();
		if (scene === "usage" || scene === "agents") {
			await expect(source).toContainText('currency: "USD"');
			await expect(source).toContainText("EUR");
		}
		if (scene === "one-time") {
			const receipt = browser.locator(".billing-scene__receipt");
			await expect(
				browser.locator(".billing-scene__receipt [data-total]"),
			).toContainText("USD 20");
			await expect(
				browser.locator(".billing-scene__receipt [data-total]"),
			).not.toContainText("USDC");
			await expect(receipt).toContainText("20 USDC");
		}
	}
});

test("the billing models switch from the keyboard", async ({
	app,
	screen,
	browser,
}) => {
	await app.open("/");
	await expect(
		browser.locator('[aria-label="Billing models"] > span[style]'),
	).toBeVisible({ timeout: 15000 });
	const chapter = screen.getByRole("region", TITLE);
	const tabs = chapter.getByRole("tablist", "Billing models");
	await tabs.getByRole("tab", "One-time", { exact: true }).tap();
	for (const { tab, scene } of MODELS.slice(1)) {
		await browser.keyboard.press("ArrowRight");
		await expect(tabs.getByRole("tab", tab, { exact: true })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(
			browser.locator(`[data-active] [data-scene="${scene}"]`),
		).toBeVisible();
	}
	await browser.keyboard.press("Home");
	await expect(
		tabs.getByRole("tab", "One-time", { exact: true }),
	).toHaveAttribute("aria-selected", "true");
	await browser.keyboard.press("End");
	await expect(
		browser.locator('[data-active] [data-scene="agents"]'),
	).toBeVisible();
});

for (const width of [360, 1440]) {
	test(`the Billing chapter causes no horizontal overflow at ${width}px`, async ({
		app,
		screen,
		browser,
	}) => {
		await browser.setViewport({ width, height: 900 });
		await app.open("/");
		await expect(
			browser.locator('[aria-label="Billing models"] > span[style]'),
		).toBeVisible({ timeout: 15000 });
		const tabs = screen
			.getByRole("region", TITLE)
			.getByRole("tablist", "Billing models");
		for (const { tab } of MODELS) {
			await tabs.getByRole("tab", tab, { exact: true }).tap();
			const overflow = await browser.evaluate(
				() =>
					document.documentElement.scrollWidth -
					document.documentElement.clientWidth,
			);
			expect(overflow).toBeLessThanOrEqual(0);
		}
	});

	test(`the usage meter shows daily calls and bills each new event at ${width}px`, async ({
		app,
		browser,
		screen,
	}) => {
		await browser.setViewport({ width, height: 900 });
		await app.open("/");
		await expect(
			browser.locator('[aria-label="Billing models"] > span[style]'),
		).toBeVisible({ timeout: 15000 });
		const chapter = screen.getByRole("region", TITLE);
		await chapter.getByRole("tab", "Usage", { exact: true }).tap();
		const scene = browser.locator('[data-scene="usage"]');
		await expect(scene).toBeVisible();
		await browser.evaluate(() => {
			document
				.querySelector('[data-scene="usage"]')
				?.scrollIntoView({ block: "center", behavior: "instant" });
			return null;
		});
		await chapter.getByRole("radio", "Oct 3, 3,100 calls").tap();
		await expect(scene).toContainText("Oct 3 · 3,100 calls");
		await app.screenshot("daily-" + width);
		const send = chapter.getByRole("button", "Send event");
		await send.tap();
		await expect(scene).toContainText("Recorded");
		await expect(chapter.getByRole("region", "Daily API calls")).toContainText(
			"Today",
		);
		const totals = browser.locator(
			'[data-scene="usage"] .billing-card__totals dd',
		);
		const calls = Number(
			(await totals.first().getAttribute("aria-label"))?.replace(/\D/g, ""),
		);
		expect(calls).toBeGreaterThan(0);
		await send.tap();
		await expect(totals.first()).toHaveAttribute(
			"aria-label",
			(calls + 1).toLocaleString("en-US") + " calls",
		);
		await expect(totals.last()).toHaveAttribute(
			"aria-label",
			new Intl.NumberFormat("en-US", {
				style: "currency",
				currency: "USD",
				currencyDisplay: "code",
			}).format((calls + 1) / 100),
		);
		const centered = await browser.evaluate(() => {
			const scene = document.querySelector('[data-scene="usage"]');
			const pane = scene?.closest('[data-theme="light"]');
			if (!scene || !pane) return false;
			const box = scene.getBoundingClientRect();
			const frame = pane.getBoundingClientRect();
			return (
				Math.abs(box.left + box.right - frame.left - frame.right) < 3 &&
				Math.abs(box.top + box.bottom - frame.top - frame.bottom) < 3 &&
				scene.scrollWidth <= scene.clientWidth &&
				scene.scrollHeight <= scene.clientHeight
			);
		});
		expect(centered).toBe(true);
		await app.screenshot("meter-" + width);
	});
	test(`the seats meter updates the next invoice at ${width}px`, async ({
		app,
		browser,
		screen,
	}) => {
		await browser.setViewport({ width, height: 900 });
		await app.open("/");
		await expect(
			browser.locator('[aria-label="Billing models"] > span[style]'),
		).toBeVisible({ timeout: 15000 });
		const chapter = screen.getByRole("region", TITLE);
		await chapter.getByRole("tab", "Seats", { exact: true }).tap();
		const scene = browser.locator('[data-scene="seats"]');
		await expect(scene).toBeVisible();
		await browser.evaluate(() => {
			document
				.querySelector('[data-scene="seats"]')
				?.scrollIntoView({ block: "center", behavior: "instant" });
			return null;
		});
		const total = browser
			.locator('[data-scene="seats"] .billing-card__totals dd')
			.last();
		const monthly = (n: number) =>
			new Intl.NumberFormat("en-US", {
				style: "currency",
				currency: "USD",
				currencyDisplay: "code",
				maximumFractionDigits: 0,
			}).format(n * 4);
		await expect(total).toHaveAttribute("aria-label", monthly(5));
		await app.screenshot("seats-" + width);
		const add = chapter.getByRole("button", "Add a seat", { exact: true });
		const remove = chapter.getByRole("button", "Remove a seat", {
			exact: true,
		});
		await add.tap();
		await expect(total).toHaveAttribute("aria-label", monthly(6));
		await expect(scene).toContainText("Seat added");
		await app.screenshot("added-" + width);
		await remove.tap();
		await expect(total).toHaveAttribute("aria-label", monthly(5));
		await expect(scene).toContainText("All seats in use", { timeout: 10000 });
		await remove.tap();
		await expect(scene).toContainText("Remove a member");
		await expect(total).toHaveAttribute("aria-label", monthly(5));
	});
	test(`the subscription meter advances to a paid invoice at ${width}px`, async ({
		app,
		browser,
		screen,
	}) => {
		await browser.setViewport({ width, height: 900 });
		await app.open("/");
		await expect(
			browser.locator('[aria-label="Billing models"] > span[style]'),
		).toBeVisible({ timeout: 15000 });
		const chapter = screen.getByRole("region", TITLE);
		await chapter.getByRole("tab", "Subscriptions", { exact: true }).tap();
		const scene = browser.locator('[data-scene="subscriptions"]');
		await expect(scene).toBeVisible();
		await browser.evaluate(() => {
			document
				.querySelector('[data-scene="subscriptions"]')
				?.scrollIntoView({ block: "center", behavior: "instant" });
			return null;
		});
		const invoices = chapter.getByRole("region", "Invoices");
		if (width === 360) {
			await chapter.getByRole("button", "Skip a month").tap();
			await expect(invoices).toContainText("INV-000003");
			await expect(invoices).toContainText("All paid");
			await expect(scene).toContainText("Nov 1");
		} else {
			const retry = chapter.getByRole("button", "Retry payment");
			await expect(retry).toBeVisible({ timeout: 22000 });
			await app.screenshot("failed-" + width);
			await retry.tap();
			await expect(invoices).toContainText("Retrying");
			await expect(invoices).toContainText("All paid");
			await expect(invoices).toContainText("INV-000004");
		}
		await app.screenshot("renewed-" + width);
	});
	test(`the travel desk requests approval for a cheaper flight at ${width}px`, async ({
		app,
		browser,
		screen,
	}) => {
		await browser.setViewport({ width, height: 900 });
		await app.open("/");
		await expect(
			browser.locator('[aria-label="Billing models"] > span[style]'),
		).toBeVisible({ timeout: 15000 });
		const chapter = screen.getByRole("region", TITLE);
		await chapter.getByRole("tab", "AI agents", { exact: true }).tap();
		const scene = browser.locator('[data-scene="agents"]');
		await expect(scene).toHaveAttribute("data-phase", "idle");
		await expect(scene).toContainText("Where to next?");

		await chapter.getByRole("button", "Find a cheaper flight").tap();
		await expect(scene).toHaveAttribute("data-phase", "running", {
			timeout: 10000,
		});
		await expect(scene).toContainText("Flights found", {
			timeout: 12000,
		});
		await expect(chapter.getByRole("status")).toContainText("Step 2 of 3");
		await browser.evaluate(() => {
			document
				.querySelector('[data-scene="agents"]')
				?.scrollIntoView({ block: "center", behavior: "instant" });
			return null;
		});
		const pause = chapter.getByRole("button", "Pause", { exact: true });
		const resume = chapter.getByRole("button", "Resume", { exact: true });
		const playbackColor = () =>
			browser.evaluate(() => {
				const button = document.querySelector(".billing-agent__playback");
				return button ? getComputedStyle(button).backgroundColor : null;
			});
		await app.screenshot("fares-" + width);
		const runningColor = await playbackColor();
		await pause.tap();
		await expect(resume).toBeVisible();
		await expect.poll(playbackColor).not.toBe(runningColor);
		await app.screenshot("paused-" + width);
		await resume.tap();
		await expect(pause).toBeVisible();
		await expect(scene).toHaveAttribute("data-phase", "approval", {
			timeout: 15000,
		});
		const approve = chapter.getByRole("button", "Approve and rebook");
		await expect(approve).toBeVisible();
		await expect(scene).toContainText("USD 382");
		await expect
			.poll(() =>
				browser.evaluate(() => {
					const panel = document.querySelector(
						'[data-scene="agents"] .billing-agent__scroll',
					);
					const card = panel?.querySelector('[data-active] [role="alert"]');
					if (!panel || !card) return false;
					const bounds = panel.getBoundingClientRect();
					const box = card.getBoundingClientRect();
					return (
						box.top >= bounds.top &&
						box.bottom <= bounds.bottom &&
						card.scrollWidth <= card.clientWidth &&
						panel.scrollWidth <= panel.clientWidth
					);
				}),
			)
			.toBe(true);
		await app.screenshot("approval-" + width);
		await (width === 360 ? chapter.getByRole("button", "Skip") : approve).tap();
		await expect(scene).toHaveAttribute("data-phase", "done");
		await expect(scene).toContainText(
			width === 360 ? "Original tickets kept" : "Flights rebooked",
		);
		await app.screenshot("done-" + width);
	});
}

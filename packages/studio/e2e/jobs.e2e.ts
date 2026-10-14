// Prerequisite: the fixture containers up and seeded, then `bun run --cwd apps/studio-fixture seed:jobs`.
import { describe, test } from "@e2e-dev/web";
import { expect } from "e2e";
import type { Locator, Screen } from "e2e";

import { pairingFragment } from "./support";

const QUEUES = ["Webhook", "Payment", "Invoice", "Subscription", "Email"];

const bodyRows = (screen: Screen, table: string): Locator =>
	screen
		.getByRole("table", table)
		.getByRole("rowgroup")
		.nth(1)
		.getByRole("row");

describe("jobs", { tags: ["jobs"] }, () => {
	test("the Jobs nav opens Overview, the tabs switch routes, and Overview lists every queue", async ({
		app,
		screen,
		browser,
	}) => {
		await app.open(`/${pairingFragment()}`);
		const sidebar = screen.getByRole("complementary");
		const system = sidebar.getByRole("button", "System");
		await expect(system).toBeVisible({ timeout: 15_000 });
		if ((await system.getAttribute("aria-expanded")) !== "true") {
			await system.tap();
		}
		await sidebar.getByRole("link", "Jobs").tap();
		await expect(browser).toHaveURL("/jobs");
		await expect(
			screen.getByRole("heading", "Jobs", { level: 1 }),
		).toBeVisible();

		const tabs = screen.getByRole("tablist", "Jobs views");
		for (const [name, path] of [
			["Runs", /\/jobs\/runs(\?|$)/],
			["Errors", /\/jobs\/errors$/],
			["Metrics", /\/jobs\/metrics$/],
			["Schedulers", /\/jobs\/schedulers$/],
			["Overview", /\/jobs$/],
		] as const) {
			await tabs.getByRole("tab", name).tap();
			await expect(browser).toHaveURL(path);
			await expect(tabs.getByRole("tab", name)).toBeSelected();
		}

		const queues = screen.getByRole("table", "Queues");
		await expect(bodyRows(screen, "Queues")).toHaveCount(QUEUES.length, {
			timeout: 15_000,
		});
		for (const queue of QUEUES) {
			await expect(queues.getByRole("link", queue)).toBeVisible();
		}
		// A paused queue's row carries the Paused status; a running one doesn't.
		await expect(
			queues.getByRole("row", /^Email senly-email-delivery Paused/),
		).toBeVisible();
		await expect(
			queues.getByRole("cell", "Webhook senly-webhook-delivery"),
		).toBeVisible();
	});

	test("filtering Runs to failed lists only failed jobs, and a failed job opens on its stack trace", async ({
		app,
		screen,
		browser,
	}) => {
		await app.open(`/jobs/runs${pairingFragment()}`);
		await screen.getByRole("combobox", "Filter by state").tap();
		await screen.getByRole("option", "Failed").tap();
		await expect(browser).toHaveURL(/\/jobs\/runs\?state=failed$/);
		await expect(screen.getByRole("combobox", "Filter by state")).toHaveText(
			"Failed",
		);

		const rows = bodyRows(screen, "Job runs");
		// The state cell sits after the selection and job cells; every loaded row must read Failed.
		await expect
			.poll(
				async () => {
					const states = await Promise.all(
						(await rows.all()).map((row) =>
							row.getByRole("cell").nth(3).textContent(),
						),
					);
					return [...new Set(states)];
				},
				{ timeout: 15_000 },
			)
			.toEqual(["Failed"]);

		await rows.first().getByRole("link").tap();
		await expect(browser).toHaveURL(/\/jobs\/runs\/[^/]+\/[^/?]+$/);
		const sections = screen.getByRole("tablist", "Job sections");
		await expect(sections.getByRole("tab", "Error")).toBeSelected({
			timeout: 15_000,
		});
		const panel = screen.getByRole("tabpanel", "Error");
		await expect(panel.getByRole("heading", "Error")).toBeVisible();
		await expect(
			panel.getByRole("list", "Stack frames").getByRole("listitem").first(),
		).toBeVisible();
		await expect(
			panel.getByRole("list", "Stack frames").getByRole("listitem").first(),
		).toContainText("at");
	});

	test("an enqueued delayed Invoice job opens from the toast and removes back to Runs", async ({
		app,
		screen,
		browser,
	}) => {
		const name = `e2e-charge-${Date.now()}`;
		await app.open(`/jobs${pairingFragment()}`);
		await screen.getByRole("button", "Enqueue job").tap();

		const sheet = screen.getByRole("dialog", "Enqueue job");
		await sheet.getByRole("combobox", "Queue").tap();
		await screen.getByRole("option", "Invoice").tap();
		await expect(sheet.getByRole("combobox", "Queue")).toHaveText("Invoice");
		await sheet.getByRole("combobox", "Job type").tap();
		await screen.getByRole("option", /^Charge invoice/).tap();
		await expect(sheet.getByRole("combobox", "Job type")).toHaveText(
			/Charge invoice/,
		);
		await expect(sheet.getByRole("textbox", "Payload")).toHaveValue(
			/"invoice_id"/,
		);
		await sheet.getByRole("textbox", "Job name").fill(name);
		await sheet.getByRole("textbox", "Delay in seconds").fill("3600");
		await sheet
			.getByRole("textbox", "Delay in seconds")
			.press("ControlOrMeta+Enter");

		await expect(sheet).toBeHidden();
		const toast = screen.getByRole("dialog", "Job scheduled");
		await expect(toast).toContainText(name);
		await toast.getByRole("button", "Open job").tap();

		await expect(browser).toHaveURL(
			/\/jobs\/runs\/senly-invoice-process\/[^/?]+$/,
		);
		const jobPath = new URL(await browser.url()).pathname;
		await expect(screen.getByRole("heading", name, { level: 1 })).toBeVisible();
		await expect(screen.getByRole("main").getByText("Delayed")).toBeVisible();

		await screen.getByRole("button", "More job actions").tap();
		await screen.getByRole("menuitem", "Remove job…").tap();
		const confirm = screen.getByRole("alertdialog", "Remove this job?");
		await expect(confirm).toContainText(name);
		await confirm.getByRole("button", "Remove job").tap();

		await expect(browser).toHaveURL("/jobs/runs");
		await expect(screen.getByRole("tab", "Runs")).toBeSelected();
		await expect(screen.getByRole("dialog", "Job removed")).toContainText(name);

		await app.open(`${jobPath}${pairingFragment()}`);
		await expect(screen.getByRole("heading", "No such job")).toBeVisible({
			timeout: 15_000,
		});
	});

	test("Schedulers lists the 12 repeatable schedulers", async ({
		app,
		screen,
	}) => {
		await app.open(`/jobs/schedulers${pairingFragment()}`);
		await expect(
			screen.getByRole("tab", "Repeatable 12", { selected: true }),
		).toBeVisible({ timeout: 15_000 });
		await expect(bodyRows(screen, "Repeatable schedulers")).toHaveCount(12);
	});
});

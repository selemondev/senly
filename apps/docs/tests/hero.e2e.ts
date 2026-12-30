import { test } from "@e2e-dev/web";
import { DEFAULT_VERSION } from "@senly/core";
import { expect } from "e2e";

import { evaluationPrompt } from "../src/components/landing/billing-prompt";

function captureClipboard() {
	Object.defineProperty(navigator, "clipboard", {
		configurable: true,
		value: {
			writeText: async (value: string) => {
				document.documentElement.dataset.copied = value;
			},
		},
	});
	return null;
}

test("the landing page copies one read-only evaluation prompt", async ({
	app,
	browser,
	screen,
}) => {
	await app.open("/");
	await browser.evaluate(captureClipboard);
	const button = screen.getByRole("button", "Ask your agent about Senly");
	await expect(button).toHaveCount(1);
	await button.tap();
	await expect(
		screen.getByRole("status").filter({ hasText: "Prompt copied" }),
	).toHaveText("Prompt copied");
	const prompt = await browser.evaluate(
		() => document.documentElement.dataset.copied ?? "",
	);
	expect(prompt).toBe(evaluationPrompt);
	expect(prompt.match(/^\d+\. \*\*[^*]+\*\*/gm)).toEqual([
		"1. **Understand Senly.**",
		"2. **Map billing and pricing.**",
		"3. **Show the payoff for our team.**",
		"4. **Ask before proceeding.**",
	]);
	for (const instruction of [
		"I'm exploring Senly",
		"[https://senly.dev/llms.txt](https://senly.dev/llms.txt)",
		"(https://senly.dev/evaluate.md)",
		"payment processors, payment gateways, hosted billing platforms",
		"complement, integrate with or replace",
		"If you have access to my codebase",
		"If no codebase is available",
		"monetization, pricing, payments and billing requirements",
		"how many whole files and lines we could remove",
		"Recommended, Partially Recommended or Not Recommended",
		"limitations, trade-offs",
		"Ask for approval before installing dependencies, provisioning resources or modifying files.",
		"(https://senly.dev/sandbox.md)",
	])
		expect(prompt).toContain(instruction);
	expect(prompt).not.toContain("docs.senly.dev");
});

test("mobile visitors can copy the evaluation prompt inline without clipboard access", async ({
	app,
	browser,
	screen,
}) => {
	await browser.setViewport({ width: 390, height: 844 });
	await app.open("/");
	await browser.evaluate(() => {
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: undefined,
		});
		return null;
	});
	await screen.getByRole("button", "Ask your agent about Senly").tap();
	const prompt = browser
		.locator("#hero")
		.getByRole("textbox", "Evaluation prompt");
	await expect(prompt).toBeVisible();
	await expect(prompt).toHaveValue(evaluationPrompt);
	await expect(screen.getByRole("dialog")).toHaveCount(0);
});

test("the hero and closing section copy setup for new and existing projects", async ({
	app,
	browser,
}) => {
	await app.open("/");
	await browser.evaluate(captureClipboard);
	for (const id of ["#hero", "#get-started"]) {
		const section = browser.locator(id);
		await section.scrollIntoView();
		await expect(section).toContainText(
			"Add Senly to a new or existing project",
		);
		await section.getByRole("button", "Copy prompt").tap();
		await expect(section.getByRole("button", "Copied")).toBeVisible();
		const prompt = await browser.evaluate(() => {
			const text = document.documentElement.dataset.copied ?? "";
			delete document.documentElement.dataset.copied;
			return text;
		});
		for (const step of [
			"one at a time",
			"wait for each answer",
			"monorepo",
			"Deno is not supported",
			"empty folder without a package.json",
			"Enter the new project folder",
			"Grok Build / Cursor (cursor)",
			`version: "${DEFAULT_VERSION}"`,
			"UPSTASH_REDIS_REST_URL",
			"queueConnection",
			'testClocks: process.env.NODE_ENV === "development"',
			"Run the database migration now?",
			"/docs/cli/new-app.md",
			"npx -y @senlys/mcp --mode read-only --transport stdio",
			"pnpm dlx @senlys/mcp",
			"yarn dlx @senlys/mcp",
			"bunx @senlys/mcp",
			"senly_search_docs",
			"senly_env_check",
			"senly_scan_leaks",
			"senly_search_api",
			"senly_lookup_error",
			"/docs/mcp/installation.md",
			"npm install -D @senlys/cli",
			"pnpm add -D @senlys/cli",
			"yarn add -D @senlys/cli",
			"bun add -D @senlys/cli",
			"senly init --dry-run --no-migrate",
			"@senlys/core",
			"@senlys/provider/testing",
			"simulator(daraja())",
			"senly migrate --dry-run",
			"senly trigger invoice.paid",
			"Never assume mobile money only",
			"senly dev pay <attempt_id>",
			"/docs/payments.md",
			"/docs/payments/daraja.md",
			"/docs/payments/paystack.md",
			"/docs/payments/stripe.md",
			"/docs/payments/bachs.md",
			"/docs/payments/flutterwave.md",
			"/docs/payments/custom-provider.md",
			"/docs/payments/provider-api.md",
			"/docs/payments/evm.md",
			"/docs/payments/solana.md",
			"/docs/payments/tron.md",
			"/docs/cli/dev.md",
			"/docs/checkout.md",
			"/docs/subscriptions.md",
			"/docs/metering.md",
			"/docs/invoices.md",
		])
			expect(prompt).toContain(step);
		expect(prompt.match(/^[^\n?]+\?/gm)?.slice(0, 7)).toEqual([
			"Which framework or runtime?",
			"What is the project name?",
			"Which package manager?",
			"Which database?",
			"Set DATABASE_URL locally now or later?",
			"Which Redis client?",
			"Which coding agents need Senly instructions?",
		]);
		expect(prompt).not.toContain("tunnel");
		for (const [manager, runner] of [
			["npm", "npx"],
			["pnpm", "pnpm dlx"],
			["yarn", "yarn dlx"],
			["bun", "bunx"],
		]) {
			expect(prompt).toContain(
				`${runner} @senlys/cli init --framework <framework> --name <name> --package-manager ${manager} --dialect <dialect> --redis <client> --agent "<agents>" --no-migrate\n`,
			);
		}
	}
});

test("previewing the setup shows the same steps that get copied", async ({
	app,
	browser,
}) => {
	await app.open("/");
	await browser.evaluate(captureClipboard);
	const hero = browser.locator("#hero");
	await hero.getByRole("button", "Preview MCP + CLI setup").tap();
	const dialog = browser.locator('[role="dialog"]');
	await expect(dialog).toContainText("Connect Senly MCP in read-only mode");
	await dialog.getByRole("button", "9 Guides").tap();
	await expect(dialog.getByRole("button", "9 Guides")).toHaveAttribute(
		"data-active",
		"true",
	);
	await dialog.getByRole("button", "Copy prompt").tap();
	await expect(dialog.getByRole("button", "Copied")).toBeVisible();
	const matches = await browser.evaluate(() => {
		const shown = document.querySelector<HTMLElement>(
			'[aria-label="Setup instructions"]',
		)?.innerText;
		const copied = document.documentElement.dataset.copied ?? "";
		return (
			!!shown &&
			copied.replace(/\s+/g, " ").endsWith(shown.replace(/\s+/g, " "))
		);
	});
	expect(matches).toBe(true);
	await browser.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);
});

test("mobile visitors can copy the prompt manually without clipboard access", async ({
	app,
	browser,
}) => {
	await browser.setViewport({ width: 390, height: 844 });
	await app.open("/");
	await browser.evaluate(() => {
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: undefined,
		});
		return null;
	});
	const hero = browser.locator("#hero");
	await hero.getByRole("button", "Copy prompt").tap();
	const dialog = browser.locator('[role="dialog"]');
	const prompt = dialog.getByRole("textbox", "Billing prompt");
	await expect(prompt).toBeVisible();
	await expect(dialog.getByRole("button", "Select all")).toBeVisible();
	expect(
		await browser.evaluate(
			() =>
				document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')
					?.value ?? "",
		),
	).toContain("Add Senly to a new or existing project.");
	await dialog.getByRole("button", "Close").tap();
	await expect(prompt).toHaveCount(0);
});

for (const width of [360, 1440]) {
	test(`Senly setup keeps its height when switching files at ${width}px`, async ({
		app,
		browser,
		screen,
	}) => {
		await browser.setViewport({ width, height: 900 });
		await app.open("/");
		const tabs = screen.getByRole("tablist", "Senly setup");
		await expect(
			browser.locator("#hero .code-window .code-window__indicator"),
		).toBeVisible({
			timeout: 15000,
		});
		const height = () =>
			browser.evaluate(
				() =>
					document.querySelector("#hero .code-window")!.getBoundingClientRect()
						.height,
			);
		const initial = await height();
		for (const [file, snippet] of [
			["billing.ts", `version: "${DEFAULT_VERSION}"`],
			["auth.ts", "betterAuth("],
			["db.ts", "new Pool("],
			["checkout.ts", "billing.checkout.sessions.create("],
		] as const) {
			await tabs.getByRole("tab", file).tap();
			await expect(browser.locator("#hero .code-window__code")).toContainText(
				snippet,
			);
			await expect(browser.locator("#hero .code-leaving")).toHaveCount(0);
			expect(await height()).toBe(initial);
		}
	});
}

import { test } from "@e2e-dev/web";
import { expect } from "e2e";

test("every landing chapter renders", async ({ app, screen }) => {
	await app.open("/");
	for (const title of [
		"Five billing models, one SDK",
		"If you can measure it, you can bill for it.",
		"Prebuilt billing components for React, Vue, and Svelte",
		"Complete billing, not just a checkout button",
		"Inspect customers, webhooks, and SQL in one workspace",
		"Built for the TypeScript stack you already use",
		"Extend billing with plugins",
		"Configure your email provider",
		"Set up billing in one command",
	]) {
		await expect(screen.getByRole("heading", title)).toBeAttached();
	}
});

test("the setup links open Quickstart", async ({ app, screen, browser }) => {
	await app.open("/");
	await expect(
		screen.getByRole("link", "Set up billing", { exact: true }),
	).toHaveAttribute("href", "/docs");
	await browser.evaluate(scrollToFrameworks);
	await screen.getByRole("link", "Add Senly to your app").tap();
	await expect(browser).toHaveURL("/docs");
	await expect(
		screen.getByRole("heading", "Quickstart", { level: 1 }),
	).toBeVisible();
});

test("each industry opens its own billing example", async ({ app, screen }) => {
	await app.open("/");
	await screen.getByRole("link", "Use cases", { exact: true }).tap();
	await expect(
		screen.getByRole("button", /^See billing example for /),
	).toHaveCount(9);
	await screen
		.getByRole("button", "See billing example for Solar energy")
		.tap();
	await expect(screen.getByRole("dialog", "Solar energy")).toBeVisible();
	await expect(screen.getByText("solar.output", { exact: true })).toBeVisible();
	await expect(screen.getByRole("link", "CounterStrategy")).toHaveAttribute(
		"href",
		"/docs/ingestion/hardware#counter",
	);
	await screen.getByRole("button", "Close", { exact: true }).tap();

	await screen
		.getByRole("button", "See billing example for Cloud infrastructure")
		.tap();
	await expect(screen.getByText("Meter · MAX", { exact: true })).toBeVisible();
	await expect(screen.getByText("storage.size", { exact: true })).toBeVisible();
	await expect(screen.getByText("$0.02 / GB", { exact: true })).toBeVisible();
});

test("the changelog filters updates and compares invoice states", async ({
	app,
	browser,
	screen,
}) => {
	await app.open("/");
	await screen.getByRole("link", "Changelog").first().tap();
	await expect(browser).toHaveURL("/changelog");
	await expect(
		screen.getByRole("heading", "v0.1.0", { level: 2 }),
	).toBeVisible();
	await screen.getByRole("tab", "After payment").tap();
	await expect(screen.getByRole("img", /ACME-0042 is Paid/)).toBeVisible();
	const search = screen.getByRole("searchbox", "Search updates");
	const packageFilter = screen.getByRole("combobox", "Filter by package");
	await packageFilter.tap();
	await screen.getByRole("option", "UI", { exact: true }).tap();
	await expect(
		screen.getByRole("article", "Sliding active tab indicator"),
	).toBeVisible();
	await search.fill("PostgreSQL");
	await expect(screen.getByRole("article")).toHaveCount(0);
	await screen.getByRole("button", "Clear search").tap();
	await expect(search).toHaveValue("");
	await expect(
		screen.getByRole("article", "Sliding active tab indicator"),
	).toBeVisible();
	await expect(
		screen.getByRole("article", "PostgreSQL guarded table name limits"),
	).toHaveCount(0);
	await search.fill("v0.1.0");
	await packageFilter.tap();
	await screen.getByRole("option", "Schema", { exact: true }).tap();
	await expect(
		screen.getByRole("article", "PostgreSQL guarded table name limits"),
	).toBeVisible();
	await screen.getByRole("combobox", "Filter by change").tap();
	await screen.getByRole("option", "Features").tap();
	await expect(
		screen.getByRole("article", "PostgreSQL guarded table name limits"),
	).toHaveCount(0);
	await expect(
		screen.getByRole("article", "Standalone schema compiler"),
	).toBeVisible();
	await screen.getByRole("button", "Clear filters").tap();
	await search.fill("Tron");
	await expect(
		browser.locator('#payment-networks img[src$="/tron.svg"]'),
	).toBeVisible();
	await search.fill("Ed25519");
	await expect(screen.getByRole("article")).toHaveCount(1);
	await packageFilter.tap();
	await screen.getByRole("option", "CLI", { exact: true }).tap();
	await expect(screen.getByRole("article")).toHaveCount(0);
	await screen.getByRole("button", "Clear filters").tap();
	await expect(search).toHaveValue("");
	await screen.getByRole("link", "Schema visualizer in Studio").tap();
	await expect(browser).toHaveURL("/changelog#schema-visualizer");
});

test("the changelog groups commits by area and finds older changes", async ({
	app,
	browser,
	screen,
}) => {
	await app.open("/changelog");
	await screen.getByRole("tab", "Commits", { exact: true }).tap();
	await expect(browser).toHaveURL("/changelog#commits");
	await screen
		.getByRole("button", "View all CLI commits", { exact: true })
		.tap();
	await screen.getByRole("button", "Older", { exact: true }).tap();
	await expect(
		screen.getByRole("button", "Newer", { exact: true }),
	).toBeEnabled();
	await screen.getByRole("combobox", "Filter by area").tap();
	await screen.getByRole("option", "Webhooks", { exact: true }).tap();
	const search = screen.getByRole("searchbox", "Search by subject or hash");
	await search.fill("typed webhook event bodies");
	await expect(screen.getByRole("link", /ca3f4a9a3/)).toBeVisible();
	await expect(
		screen.getByRole("link", /Merge pull request #2140/),
	).toBeVisible();
	await screen.getByRole("combobox", "Month", { exact: true }).tap();
	await screen.getByRole("option", "August 2026").tap();
	await expect(
		screen.getByRole("heading", "No matching commits."),
	).toBeVisible();
	await screen.getByRole("button", "Clear filters").tap();
	await search.fill("e010cdc0c");
	await expect(
		screen.getByRole("heading", "Repository", { exact: true }),
	).toBeVisible();
	await expect(
		screen.getByRole("link", /start the repository from the Turborepo starter/),
	).toHaveAttribute(
		"href",
		"https://github.com/selemondev/senly/commit/e010cdc0c7d3902efd62f02cad514945db580fa1",
	);
});

test("the Integrations menu opens the payment providers guide", async ({
	app,
	screen,
	browser,
}) => {
	await app.open("/");
	await screen.getByRole("button", "Integrations", { exact: true }).tap();
	await screen.getByRole("link", /^Payment providers\b/).tap();
	await expect(browser).toHaveURL("/docs/payments");
	await expect(
		browser.locator("#nd-page code.inline-command").first(),
	).toContainText("npx @senlys/cli@next doctor");
	await expect(browser.locator("#nd-page pre code.inline-command")).toHaveCount(
		0,
	);
	await screen.getByRole("link", "Tron", { exact: true }).first().tap();
	await expect(browser).toHaveURL("/docs/payments/tron");
	await expect(
		browser.locator('#nd-sidebar a[href="/docs/payments/tron"] img'),
	).toBeVisible();
	await expect(
		browser.locator('td img[src$="/tron.svg"]').first(),
	).toBeVisible();
});

test("the Docs menu opens the API reference", async ({
	app,
	screen,
	browser,
}) => {
	await app.open("/");
	await screen.getByRole("button", "Docs", { exact: true }).first().tap();
	await screen
		.getByRole("link", /^API reference\b/)
		.first()
		.tap();
	await expect(browser).toHaveURL("/docs/api");
});

test("the mobile menu closes when a visitor jumps to Plugins", async ({
	app,
	screen,
	browser,
}) => {
	await browser.setViewport({ width: 390, height: 844 });
	await app.open("/");
	const toggle = screen.getByRole("button", "Toggle Menu");
	await toggle.tap();
	await screen.getByRole("button", "Product", { exact: true }).tap();
	await screen
		.getByRole("link", /^Plugins\b/)
		.first()
		.tap();
	await expect(toggle).toHaveAttribute("aria-expanded", "false");
	await expect(browser).toHaveURL("/#ecosystem");
});

test("Configure email opens the email overview and its provider guides", async ({
	app,
	screen,
	browser,
}) => {
	await app.open("/");
	await screen.getByRole("link", "Configure email").tap();
	await expect(browser).toHaveURL("/docs/email");
	await expect(
		screen.getByRole("heading", "Overview", { level: 1 }),
	).toBeVisible();
	await screen.getByRole("table").getByRole("link", "Resend").tap();
	await expect(browser).toHaveURL("/docs/email/resend");
	await expect(
		screen.getByRole("heading", "Resend", { exact: true }),
	).toBeVisible();
});

test("Twoslash shows SDK methods and API request types", async ({
	app,
	browser,
	screen,
}) => {
	await app.open("/docs/catalog");
	const popup = browser.locator(".fd-twoslash-popover[data-open]");
	await screen.getByRole("button", "products", { exact: true }).tap();
	await expect(popup).toContainText("readonly create:");
	await screen.getByRole("button", "create", { exact: true }).first().tap();
	await expect(popup).toContainText("(property) create: (data: FieldInput");

	await app.open("/docs/api");
	await screen.getByRole("tab", "TypeScript").tap();
	await screen.getByRole("button", "fetch", { exact: true }).tap();
	await expect(popup).toContainText("Promise<Response>");
});

test("the Studio list opens the row a visitor picks", async ({
	app,
	agent,
	screen,
}) => {
	await app.open("/");
	await agent.act("in the Studio section, open the Webhooks row");
	await expect(screen.getByRole("button", "Webhooks")).toHaveAttribute(
		"aria-expanded",
		"true",
	);
});

const examples = [
	["Nuxt", "@senlys/nuxt"],
	["SvelteKit", "getClientAddress"],
	["Astro", "APIRoute"],
	["React Router", "./+types/api.billing.$"],
	["Remix", "@remix-run/node"],
	["SolidStart", "@solidjs/start/server"],
	["TanStack Start", "createFileRoute"],
	["Waku", "../../../../lib/billing"],
	["Express", "import express"],
	["Hono", "new Hono"],
	["Elysia", "new Elysia"],
	["Nitro", "defineHandler"],
	["Node.js", "node:http"],
	["Bun", "Bun.serve"],
	["Next.js", "@/lib/billing"],
] as const;

// Offscreen chapters defer layout until they approach the viewport.
function scrollToFrameworks() {
	document
		.querySelector("#frameworks")
		?.scrollIntoView({ block: "center", behavior: "instant" });
	return null;
}

for (const path of ["/", "/docs"]) {
	test(`framework snippets switch without reloading on ${path}`, async ({
		app,
		screen,
		browser,
	}) => {
		await app.open(path);
		const landing = path === "/";
		const picker = landing
			? screen.getByRole("radiogroup", "Frameworks")
			: screen.getByRole("list", "Supported frameworks and runtimes");
		const card = landing ? ".frameworks-card" : ".docs-code-window";
		const code = browser.locator(card + " .code-window__code");
		if (landing) await browser.evaluate(scrollToFrameworks);
		await expect(
			browser.locator(card + " .code-window__indicator"),
		).toBeVisible({ timeout: 20000 });
		await expect(code).toContainText("@/lib/billing");
		if (!landing)
			await expect(code.getByRole("button", "handler").first()).toBeVisible();
		for (const [name, fragment] of examples) {
			await picker
				.getByRole(landing ? "radio" : "button", name, { exact: true })
				.tap();
			await expect(code).toContainText(fragment);
			const label = landing ? `Senly with ${name}` : `${name} integration`;
			const tabs = screen.getByRole("tablist", label);
			await tabs.getByRole("tab").nth(1).tap();
			await expect(code).toContainText(
				name === "Nuxt" ? "defineSenlyConfig" : "createSenly",
			);
			if ((await tabs.getByRole("tab").count()) === 3) {
				await tabs.getByRole("tab").nth(2).tap();
				await expect(code).toContainText("billing.checkout.sessions.create");
				if (!landing)
					await expect(
						code.getByRole("button", "sessions", { exact: true }),
					).toBeVisible();
			}
			await tabs.getByRole("tab").first().tap();
			await expect(code).toContainText(fragment);
		}
	});
}

test("framework snippets stay readable when highlighting fails", async ({
	app,
	screen,
	browser,
}) => {
	await browser.route(
		"**/snippets/frameworks/dark/astro.json",
		async (route) => {
			await route.fulfill({ status: 503, body: "Unavailable" });
		},
	);
	await app.open("/");
	await browser.evaluate(scrollToFrameworks);
	await expect(
		browser.locator(".frameworks-card .code-window__indicator"),
	).toBeVisible({ timeout: 20000 });
	await screen.getByRole("radio", "Astro", { exact: true }).tap();
	await expect(
		browser.locator(".frameworks-card .code-window__code pre:not(.shiki)"),
	).toContainText("APIRoute");
});

test("the CLI terminal loads on approach and shows the selected command", async ({
	app,
	browser,
	screen,
}) => {
	await app.open("/");
	const terminal = screen.getByRole("region", "Terminal");
	await expect(browser.locator('#cli [aria-label="Terminal"]')).toHaveCount(0);
	await browser.evaluate(() => {
		document
			.querySelector("#cli")
			?.scrollIntoView({ block: "center", behavior: "instant" });
		return null;
	});
	await expect(terminal).toBeVisible({ timeout: 15000 });
	await screen.getByRole("button", "doctor").tap();
	await expect(
		browser.locator('#cli [aria-label="npx @senlys/cli@next doctor"]'),
	).toBeVisible();
});

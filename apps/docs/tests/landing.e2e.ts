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
	await expect(
		screen.getByRole("link", /export typed webhook event bodies/),
	).toBeVisible();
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
	await screen
		.getByRole("list", "Services")
		.getByRole("link", /^Payment providers\b/)
		.tap();
	await expect(browser).toHaveURL("/docs/payments");
	await expect(browser.locator("#nd-page")).toContainText(
		"npx @senlys/cli doctor",
	);
	await expect(browser.locator("#nd-page pre code.inline-command")).toHaveCount(
		0,
	);
	await screen.getByRole("link", "Tron", { exact: true }).first().tap();
	await expect(browser).toHaveURL("/docs/payments/tron");
	await expect(
		browser
			.locator('#nd-page a[href="/docs/cli/doctor"] code.inline-command')
			.first(),
	).toContainText("doctor");
	await expect(
		browser.locator('#nd-sidebar a[href="/docs/payments/tron"] img'),
	).toBeVisible();
	await expect(
		browser.locator('td img[src$="/tron.svg"]').first(),
	).toBeVisible();
});

test("the payment providers guide supports keyboard access to the settings table", async ({
	app,
	browser,
}) => {
	await browser.setViewport({ width: 390, height: 844 });
	await app.open("/docs/payments");
	const settings = browser
		.locator("#nd-page .fd-scroll-container:has(> table)")
		.filter({ hasText: "Required variables" });
	await settings.getByRole("link").first().focus();
	await browser.keyboard.press("Shift+Tab");
	await expect(settings).toBeFocused();
	await settings.getByRole("link", "stripe", { exact: true }).press("Enter");
	await expect(browser).toHaveURL("/docs/payments/stripe");
	await expect(browser.locator("#nd-page")).toContainText(
		"STRIPE_WEBHOOK_SECRET",
	);
});

test("the payment providers guide links to each setup page", async ({
	app,
	browser,
}) => {
	for (const [name, setting] of [
		["Daraja", "DARAJA_PASS_KEY"],
		["Paystack", "PAYSTACK_INTEGRATION_ID"],
		["Stripe", "STRIPE_ACCOUNT_ID"],
		["Bachs", "BACHS_API_KEY"],
		["Flutterwave", "FLUTTERWAVE_ACCOUNT_ID"],
	] as const) {
		await app.open("/docs/payments");
		const article = browser.locator("#nd-page");
		await expect(browser.locator('img[src*="paystack" i]')).toHaveCount(0);
		await article
			.getByRole("table")
			.first()
			.getByRole("link", name, { exact: true })
			.tap();
		await expect(browser).toHaveURL(`/docs/payments/${name.toLowerCase()}`);
		const link = `#nd-sidebar a[href="/docs/payments/${name.toLowerCase()}"]`;
		const icon = browser.locator(
			`${link} ${name === "Paystack" ? "svg" : "img"}`,
		);
		await expect(icon).toBeVisible();
		if (name === "Stripe") {
			await expect(icon).toHaveAttribute("src", "/logos/stripe.svg");
		}
		await expect(article).toContainText(setting);
		await expect(article).toContainText("Test a Payment");
	}
});

test("the payment providers guide keeps the package choice for the adapter test", async ({
	app,
	browser,
}) => {
	await app.open("/docs/payments");
	const article = browser.locator("#nd-page");
	await article.getByRole("link", "create a custom payment provider").tap();
	await expect(browser).toHaveURL("/docs/payments/custom-provider");
	await article.getByRole("tab", "bun").first().tap();
	await expect(article.getByRole("tabpanel", "bun").first()).toContainText(
		"bun add @senlys/provider",
	);
	await expect(article.getByRole("tabpanel", "bun").last()).toContainText(
		"bun src/check-demo.ts",
	);
	await article
		.getByRole("link", "Provider API reference", { exact: true })
		.first()
		.tap();
	await expect(browser).toHaveURL("/docs/payments/provider-api");
	await expect(article).toContainText("collect.query(input, signal)");
});

test("the API reference keeps long webhook names and their anchor links on screen", async ({
	app,
	browser,
}) => {
	await browser.setViewport({ width: 390, height: 844 });
	await app.open("/docs/api/webhook-events/payments-and-checkout");
	await expect(
		browser.locator("#payment_intentrequires_reconciliation"),
	).toContainText("payment_intent.requires_reconciliation");
	const overflow = await browser.evaluate(
		() =>
			document.documentElement.scrollWidth -
			document.documentElement.clientWidth,
	);
	expect(overflow).toBeLessThanOrEqual(0);
});

for (const [label, url] of [
	["API reference", "/docs/api"],
	["Provider API", "/docs/payments/provider-api"],
] as const) {
	test(`the Docs menu opens ${label}`, async ({ app, screen, browser }) => {
		await app.open("/");
		await screen.getByRole("button", "Docs", { exact: true }).first().tap();
		await screen
			.getByRole("list", "Reference")
			.getByRole("link", new RegExp(`^${label}\\b`))
			.tap();
		await expect(browser).toHaveURL(url);
	});
}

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
		.getByRole("list", "Developer tools")
		.getByRole("link", /^Plugins\b/)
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
	await app.open("/docs/email");
	await screen.getByRole("table").getByRole("link", "Sendy").tap();
	await expect(browser).toHaveURL("/docs/email/sendy");
	await expect(
		screen.getByRole("heading", "Sendy", { level: 1 }),
	).toBeVisible();
});

test("the Integrations menu opens SMS providers and the Twilio guide", async ({
	app,
	screen,
	browser,
}) => {
	await app.open("/");
	await screen.getByRole("button", "Integrations", { exact: true }).tap();
	await screen
		.getByRole("list", "Services")
		.getByRole("link", /^SMS providers\b/)
		.tap();
	await expect(browser).toHaveURL("/docs/sms");
	await screen.getByRole("table").getByRole("link", "Twilio").tap();
	await expect(browser).toHaveURL("/docs/sms/twilio");
	await expect(
		screen.getByRole("heading", "Twilio", { level: 1 }),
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
		browser.locator('#cli [aria-label="npx @senlys/cli doctor"]'),
	).toBeVisible();
});

test("the API version follows the topic, saved choice and explicit links", async ({
	app,
	browser,
	screen,
}) => {
	await app.open("/docs/checkout");
	await screen
		.getByRole("button", "API version 2026-12-27, change version")
		.tap();
	await screen.getByRole("menuitem", "2026-11-26 Supported").tap();
	await expect(browser).toHaveURL("/docs/2026-11-26/checkout");
	await expect(browser.locator("#nd-page")).not.toContainText(
		"Hosted checkout",
	);
	await screen.getByRole("button", "Compare changes").tap();
	await expect(browser.locator("[data-version-diff]")).toContainText(
		"Hosted checkout",
	);
	await screen.getByRole("button", "Hide changes").tap();
	await browser
		.locator('#nd-page a[href="/docs/2026-11-26/catalog"]')
		.first()
		.tap();
	await expect(browser).toHaveURL("/docs/2026-11-26/catalog");
	await app.open("/docs/webhooks");
	await expect(browser).toHaveURL("/docs/2026-11-26/webhooks");
	await app.open("/docs/2026-12-27/checkout");
	await expect(browser.locator("#hosted-checkout")).toBeVisible();
	await expect(browser).toHaveURL("/docs/2026-12-27/checkout");
});

test("the API version menu handles a topic missing from an older release on mobile", async ({
	app,
	browser,
	screen,
}) => {
	await browser.setViewport({ width: 390, height: 844 });
	await app.open("/docs/2026-12-27/payments/stripe");
	await screen
		.getByRole("button", "API version 2026-12-27, change version")
		.tap();
	await screen.getByRole("menuitem", "2026-11-26 Quickstart").tap();
	await expect(browser).toHaveURL("/docs/2026-11-26?unavailable=1");
	await expect(browser.locator("[data-version-notice]")).toContainText(
		"Page unavailable in this version.",
	);
	await expect(
		screen.getByRole("heading", "Quickstart", { exact: true }),
	).toBeVisible();
});

test("the API version limits search to its own guides", async ({
	app,
	browser,
	screen,
}) => {
	await app.open("/docs/2026-11-26/catalog");
	await screen
		.getByRole("button", "Search documentation", { exact: false })
		.tap();
	await browser.locator("[data-senly-search] input").fill("Checkout Sessions");
	await browser
		.locator("[data-result]")
		.filter({ hasText: "Checkout Sessions" })
		.first()
		.tap();
	await expect(browser).toHaveURL("/docs/2026-11-26/checkout");
	await screen
		.getByRole("button", "Search documentation", { exact: false })
		.tap();
	await browser.locator("[data-senly-search] input").fill("Flutterwave");
	await expect(browser.locator("[data-search-empty]")).toContainText(
		"No results",
	);
	await app.open("/docs/2026-12-27/checkout");
	await screen
		.getByRole("button", "Search documentation", { exact: false })
		.tap();
	await browser.locator("[data-senly-search] input").fill("Flutterwave");
	await browser
		.locator("[data-result]")
		.filter({ hasText: "Flutterwave" })
		.first()
		.tap();
	await expect(browser).toHaveURL("/docs/2026-12-27/payments/flutterwave");
});

test("the public evaluation directory serves raw text without credentials", async ({
	app,
}) => {
	for (const path of [
		"/llms.txt",
		"/llms-full.txt",
		"/evaluate.md",
		"/capabilities.md",
		"/architecture.md",
		"/integrate.md",
		"/quickstart.md",
		"/sandbox.md",
		"/migrate.md",
		"/SKILL.md",
	]) {
		const response = await fetch(new URL(path, app.baseUrl), {
			redirect: "error",
		});
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type") ?? "").toMatch(
			/^text\/(markdown|plain)/,
		);
		expect(
			(await response.text()).startsWith(
				path === "/SKILL.md" ? "---\nname: senly" : "# ",
			),
		).toBe(true);
	}
});

test("the API version scopes the Markdown directory and the full document", async ({
	app,
}) => {
	const read = async (path: string) => {
		const response = await fetch(new URL(path, app.baseUrl));
		expect(response.status).toBe(200);
		return response.text();
	};
	const directory = await read("/docs/2026-11-26/llms.txt");
	expect(directory).toContain("/docs/2026-11-26/checkout.md");
	expect(directory).not.toContain("/docs/2026-12-27/");
	const archive = await read("/docs/2026-11-26/llms-full.txt");
	expect(archive).toContain("/docs/2026-11-26/api/checkout-sessions");
	expect(archive).not.toContain("2026-12-27");
	expect(archive).not.toContain("selection.quote");
	const latest = await read("/llms.txt");
	expect(latest).toContain("/docs/2026-12-27/payments/stripe.md");
	expect(latest).not.toContain("/docs/2026-11-26/");
	expect(await read("/docs/2026-12-27/api/checkout-sessions.md")).toContain(
		"selection.quote",
	);
});

test("the homepage footer links to the project and opens Quickstart", async ({
	app,
	browser,
	screen,
}) => {
	await app.open("/");
	const footer = screen.getByRole("navigation", "Footer");
	for (const title of ["Developer tools", "Billing", "Resources", "Project"]) {
		await expect(
			footer.getByRole("heading", title, { exact: true }),
		).toBeVisible();
	}
	for (const [name, path] of [
		["Senly Schema", "/schema"],
		["Subscriptions", "/docs/subscriptions"],
		["RSS feed for Senly updates", "/changelog.xml"],
	] as const) {
		await expect(footer.getByRole("link", name)).toHaveAttribute("href", path);
	}
	await expect(footer.getByRole("link", "GitHub")).toHaveAttribute(
		"href",
		"https://github.com/selemondev/senly",
	);
	await expect(footer.getByRole("link", "Changelog")).toHaveAttribute(
		"href",
		"/changelog",
	);
	await expect(
		footer.getByRole("link", "Report a vulnerability"),
	).toHaveAttribute(
		"href",
		"https://github.com/selemondev/senly/security/advisories/new",
	);
	await footer.getByRole("link", "Docs", { exact: true }).tap();
	await expect(browser).toHaveURL("/docs");
	await expect(
		screen.getByRole("heading", "Quickstart", { level: 1 }),
	).toBeVisible();
});

test("regional examples match Markdown after navigating between guides", async ({
	app,
	browser,
	screen,
}) => {
	const response = await fetch(new URL("/docs/catalog.md", app.baseUrl));
	const catalog = await response.text();
	const price = /The monthly plan costs ([A-Z]{3} [\d,.]+)/.exec(catalog)?.[1];
	const amount = /unit_amount: (\d+)/.exec(catalog)?.[1];
	if (!price || !amount)
		throw new Error("Missing monthly price in catalog Markdown");

	const article = browser.locator("#nd-page");
	await app.open("/docs/concepts");
	await expect(article).toContainText(`The Pro plan costs ${price}`);
	await screen.getByRole("link", "create a replacement price").tap();
	await expect(browser).toHaveURL("/docs/catalog");
	await expect(article).toContainText(`The monthly plan costs ${price}`);
	await expect(article).toContainText(`unit_amount: ${amount},`);
	await screen.getByRole("link", "minor units", { exact: true }).tap();
	await expect(browser).toHaveURL("/docs/concepts/money");
	await expect(article).toContainText(
		`An invoice for ${price} stores the amount as ${amount}`,
	);
	await expect(article).toContainText(
		`money(${amount}, "${price.slice(0, 3)}")`,
	);
});

test("regional examples keep the guide's currency through a policy refusal", async ({
	app,
	browser,
	screen,
}) => {
	const guide = await fetch(new URL("/docs/agents.md", app.baseUrl));
	const currency = /currency: "([A-Z]{3})", max_amount: 500000/.exec(
		await guide.text(),
	)?.[1];
	if (!currency) throw new Error("Missing spend cap in the agent guide");
	await app.open("/docs/agents");
	await screen.getByText("Commercial Solar Pack", { exact: true }).tap();
	await screen.getByRole("button", "Create quote").tap();
	await expect(browser.locator("#nd-page")).toContainText(
		`${currency} 8,500.00 is over the ${currency} 5,000.00 cap`,
	);
});

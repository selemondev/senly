import { test } from "@e2e-dev/web";
import { expect } from "e2e";

const HERO = "Billing from the command line";

test("every CLI section renders", async ({ app, screen }) => {
	await app.open("/cli");
	await expect(screen.getByRole("heading", HERO, { level: 1 })).toBeVisible();
	await expect(screen.getByRole("link", "Local chains")).toHaveAttribute(
		"href",
		"/docs/cli/dev",
	);
	for (const title of [
		"Test clocks",
		"Webhook forwarding",
		"Local chains",
		"Agent instructions",
		"Application setup",
		"Test a failed renewal",
		"Scripts and CI",
		"Billing in one command",
	]) {
		await expect(screen.getByRole("heading", title)).toBeAttached();
	}
});

test("the Product menu links to the CLI page", async ({
	app,
	screen,
	browser,
}) => {
	await app.open("/");
	await screen.getByRole("button", "Product").first().tap();
	await screen
		.getByRole("link", "CLI Setup, migrations, checks and payment logs")
		.first()
		.tap();
	await expect(browser).toHaveURL("/cli");
	await expect(screen.getByRole("heading", HERO, { level: 1 })).toBeVisible();
});

test("each command finishes with its result inline", async ({
	app,
	browser,
	screen,
}) => {
	await app.open("/cli");
	await browser.evaluate(() => {
		document
			.getElementById("workflows")!
			.scrollIntoView({ behavior: "instant", block: "center" });
		return null;
	});
	await expect(screen.getByText(/Created test clock/)).toBeVisible({
		timeout: 15000,
	});
	await expect(
		screen.getByRole("region", "Test payments output"),
	).toBeVisible();
	await screen.getByRole("tab", "Safe migrations").tap();
	const output = screen.getByRole("region", "Safe migrations output");
	await expect(output).toHaveAttribute("aria-busy", "true");
	await app.screenshot("cli-typing");

	await expect(output.getByText(/Dry run. Nothing was changed/)).toBeVisible({
		timeout: 12000,
	});
	await expect(output).toHaveAttribute("aria-busy", "false");
	await expect(output.getByRole("img", "Command succeeded")).toBeVisible();
	expect(
		await browser.evaluate(
			() =>
				document.querySelectorAll('#cli-output [aria-label="Step succeeded"]')
					.length,
		),
	).toBe(5);
	await expect(
		screen.getByRole("link", "Explore Schema migrations"),
	).toHaveAttribute("href", "/schema#migrations");
});

test("command categories expose copyable commands and matching guides", async ({
	app,
	screen,
	browser,
}) => {
	await app.open("/cli");
	await browser.evaluate(() => {
		document
			.getElementById("workflows")!
			.scrollIntoView({ behavior: "instant", block: "center" });
		return null;
	});
	await expect(screen.getByText(/Created test clock/)).toBeVisible({
		timeout: 15000,
	});
	await screen.getByRole("button", "Related commands").tap();
	await expect(
		screen.getByRole("link", /clocks create.*documentation/),
	).toHaveAttribute("href", "/docs/cli/clock");
	await screen.getByRole("tab", "Safe migrations").tap();
	await expect(
		screen.getByRole(
			"button",
			"Copy command npx @senlys/cli@next migrate --dry-run",
		),
	).toBeVisible();
	const picker = screen.getByRole(
		"combobox",
		"Package manager for related commands",
	);
	await picker.tap();
	for (const manager of ["npm", "pnpm", "yarn", "bun"]) {
		await expect(screen.getByRole("option", manager)).toBeVisible();
	}
	await browser.keyboard.press("Escape");
	await expect(picker).toHaveAttribute("aria-expanded", "false");
	await picker.tap();
	await screen.getByRole("option", "bun").tap();
	await screen.getByRole("tab", "Coding agents").tap();
	await expect(
		screen.getByRole(
			"button",
			"Copy command bunx @senlys/cli@next mcp --print-config cursor",
		),
	).toBeVisible();
	// Capture the clipboard boundary without requiring browser clipboard permissions.
	await browser.evaluate(() => {
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: {
				writeText: async (value: string) => {
					document.documentElement.dataset.copied = value;
				},
			},
		});
		return null;
	});
	await screen
		.getByRole(
			"button",
			"Copy command bunx @senlys/cli@next mcp --print-config cursor",
		)
		.tap();
	expect(
		await browser.evaluate(
			() => document.documentElement.dataset.copied ?? null,
		),
	).toBe("bunx @senlys/cli@next mcp --print-config cursor");
	await expect(
		screen
			.getByRole("region", "Coding agents output")
			.getByRole("img", "Command succeeded"),
	).toBeVisible({ timeout: 15000 });
	expect(
		await browser.evaluate(
			() => document.querySelector("#cli-output code")?.textContent ?? null,
		),
	).toBe('bunx @senlys/cli@next ai "add a yearly plan"✓');
	await screen.getByRole("tab", "Setup checks").tap();
	await expect(
		screen.getByRole("link", "doctor documentation"),
	).toHaveAttribute("href", "/docs/cli/doctor");
});

for (const width of [360, 768, 1440]) {
	test(
		"CLI workflows and command list fit at " + width,
		async ({ app, browser, screen }) => {
			await browser.setViewport({ width, height: 900 });
			await app.open("/cli");
			await expect(screen.getByRole("heading", HERO)).toBeVisible();
			await browser.evaluate(() => {
				document
					.getElementById("workflows")!
					.scrollIntoView({ behavior: "instant", block: "center" });
				return null;
			});
			for (const label of [
				"Test payments",
				"Safe migrations",
				"Setup checks",
				"Coding agents",
			]) {
				await expect(screen.getByRole("tab", label)).toBeVisible();
			}
			await expect(screen.getByText(/Created test clock/)).toBeVisible({
				timeout: 15000,
			});
			await app.screenshot("cli-running-" + width);
			await expect(
				screen.getByText(/Triggered\s+payment_intent\.succeeded/),
			).toBeVisible({
				timeout: 10000,
			});
			await browser.evaluate(() => {
				window.scrollTo({ top: 0, behavior: "instant" });
				return null;
			});
			await app.screenshot("cli-hero-" + width);
			const stacked = await browser.evaluate(() => {
				const title = document
					.getElementById("hero-title")!
					.getBoundingClientRect();
				const demo = document.getElementById("workflows")!;
				const panel = demo.getBoundingClientRect();
				demo.scrollIntoView({ block: "center", behavior: "instant" });
				return (
					panel.top > title.bottom &&
					Math.abs(title.left + title.right - (panel.left + panel.right)) < 4
				);
			});
			expect(stacked).toBe(true);
			const output = screen.getByRole("region", "Test payments output");
			await expect(output.getByRole("img", "Command succeeded")).toBeVisible();
			expect(
				await browser.evaluate(
					() =>
						document.querySelectorAll(
							'#cli-output [aria-label="Step succeeded"]',
						).length,
				),
			).toBe(5);
			await expect(output.getByText(/The app recorded/)).toBeVisible();
			await app.screenshot("cli-terminal-" + width);
			await browser.evaluate(() => {
				document
					.getElementById("setup")!
					.scrollIntoView({ behavior: "instant" });
				return null;
			});
			await app.screenshot("cli-setup-" + width);
			await screen.getByRole("button", "Related commands").tap();
			await expect(
				screen.getByRole("link", /clocks create.*documentation/),
			).toBeAttached();
			const fits = await browser.evaluate(() => {
				const commands = document.getElementById("commands")!;
				commands.scrollIntoView({ behavior: "instant" });
				return (
					document.documentElement.scrollWidth <= innerWidth &&
					["workflows", "commands"].every((id) => {
						const element = document.getElementById(id)!;
						return element.scrollWidth <= element.clientWidth;
					})
				);
			});
			await app.screenshot("cli-commands-" + width);
			expect(fits).toBe(true);
		},
	);
}

test("the timer advances after the payment result and tabs support the keyboard", async ({
	app,
	screen,
	browser,
}) => {
	await app.open("/cli");
	await browser.evaluate(() => {
		document
			.getElementById("workflows")!
			.scrollIntoView({ block: "center", behavior: "instant" });
		return null;
	});
	await expect(
		screen.getByText(/Triggered\s+payment_intent\.succeeded/),
	).toBeVisible({
		timeout: 15000,
	});
	const payment = screen.getByRole("tab", "Test payments");
	await expect(payment).toHaveAttribute("aria-selected", "true");
	const migrations = screen.getByRole("tab", "Safe migrations");
	await expect(migrations).toHaveAttribute("aria-selected", "true", {
		timeout: 8000,
	});
	await migrations.tap();
	await browser.keyboard.press("ArrowRight");
	await expect(screen.getByRole("tab", "Setup checks")).toHaveAttribute(
		"aria-selected",
		"true",
	);
	await expect(
		screen
			.getByRole("region", "Setup checks output")
			.getByRole("img", "Command failed"),
	).toBeVisible({ timeout: 10000 });
	expect(
		await browser.evaluate(
			() =>
				document.querySelectorAll('#cli-output [aria-label="Step succeeded"]')
					.length,
		),
	).toBe(3);
});

test("the coding agent command appears once with its completion tick", async ({
	app,
	screen,
	browser,
}) => {
	await app.open("/cli#agents");
	const output = screen.getByRole("region", "Coding agents output");
	await expect(output.getByRole("img", "Command succeeded")).toBeVisible({
		timeout: 15000,
	});
	expect(
		await browser.evaluate(
			() =>
				document.querySelectorAll('#cli-output [aria-label="Step succeeded"]')
					.length,
		),
	).toBe(4);
	expect(
		await browser.evaluate(
			() => document.querySelector("#cli-output code")?.textContent ?? null,
		),
	).toBe('npx @senlys/cli@next ai "add a yearly plan"✓');
	await expect(output.getByText(/Claude Code finished/)).toBeVisible();
});

test("renewal commands show a failed payment and its successful retry", async ({
	app,
	screen,
	browser,
}) => {
	await app.open("/cli#renewal");
	const section = screen.getByRole("region", "Test a failed renewal");
	await expect(
		section.getByRole("button", "Set the payment outcomes"),
	).toHaveAttribute("aria-expanded", "true");
	await expect(section.getByText("Upcoming")).toBeVisible();
	await expect(section.getByText("Upcoming", { exact: true })).toHaveAttribute(
		"data-tone",
		"neutral",
	);
	await section.getByRole("button", "Advance to the renewal").tap();
	await expect(section.getByText("Past due")).toBeVisible();
	await expect(section.getByText("Past due", { exact: true })).toHaveAttribute(
		"data-tone",
		"warning",
	);
	await expect(section.getByText("Open")).toBeVisible();
	await expect(section.getByText("Open", { exact: true })).toHaveAttribute(
		"data-tone",
		"info",
	);
	await expect(
		section.getByRole("button", /Copy command .*--to 1d --wait/),
	).toBeVisible();
	await browser.keyboard.press("Tab");
	await browser.keyboard.press("Tab");
	await browser.keyboard.press("Enter");
	await expect(section.getByText("Paid")).toBeVisible();
	await expect(section.getByText("Paid", { exact: true })).toHaveAttribute(
		"data-tone",
		"success",
	);
	await expect(section.getByText("Active")).toBeVisible();
	await expect(section.getByText("Active", { exact: true })).toHaveAttribute(
		"data-tone",
		"success",
	);
	await expect(
		section.getByRole("button", /Copy command .*--next-event --wait/),
	).toBeVisible();
	await expect(
		section.getByRole("link", "Test payment retries"),
	).toHaveAttribute("href", "/docs/test-clocks#dunning");
});

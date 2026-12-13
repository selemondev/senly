import {
	installCommand,
	PACKAGE_MANAGERS,
	type PackageManager,
	runCommand,
} from "./kit/install-command";

export const billingRequest = "Add Senly billing to my app";

const runners: Record<PackageManager, string> = {
	npm: "npx senly",
	pnpm: "pnpm exec senly",
	yarn: "yarn senly",
	bun: "bun run senly",
};

const commands = PACKAGE_MANAGERS.map((manager) => {
	const mcp = runCommand(
		manager,
		manager === "npm" ? "-y @senlys/mcp@next" : "@senlys/mcp@next",
		"--mode read-only --transport stdio",
	);
	const install = installCommand(manager, "-D @senlys/cli@next");
	return `${manager}\n  MCP: ${mcp}\n  Install CLI: ${install}\n  Local runner: ${runners[manager]}`;
});

const guides = [
	"mcp/installation",
	"cli/installation",
	"cli/init",
	"cli/migrate",
	"catalog",
	"checkout",
	"subscriptions",
	"metering",
	"invoices",
	"webhooks",
	"test-clocks",
	"cli/doctor",
	"cli/trigger",
];

export function billingSteps() {
	const site =
		window.location.hostname === "senly.dev"
			? "https://senly.dev"
			: "https://beta.senly.dev";
	return [
		{
			title: "Inspect the app",
			lines: [
				"Find the app package, lockfile, framework, runtime (Node.js 24+ or Bun), authentication, database (PostgreSQL or MySQL), Redis client and existing billing code. Reuse compatible packages and preserve existing integrations.",
				"Check which flows the app needs: one-time checkout, subscriptions, usage billing or invoices. Ask about missing requirements before changing code. Implement only the requested flows. Never invent prices, plans or usage rules.",
				"Work locally with the test simulator. Never access production, read raw secret files, print credentials or commit secrets.",
			],
		},
		{
			title: "Connect Senly MCP in read-only mode",
			lines: [
				"Reuse a trusted, read-only Senly MCP connection for this local workspace. If none exists and the editor supports MCP, register senly over stdio in the project using the matching MCP command below. Respect the editor’s approval flow. Keep credentials out of the configuration and leave global settings unchanged.",
				'Verify the connection with senly_search_docs using the query "checkout". Use senly_read_doc for relevant results and senly_env_check to identify missing or invalid variable names. Look up error codes with senly_lookup_error.',
				"If MCP is unavailable, needs a restart or lacks a topic, skip MCP setup and continue with the CLI and the relevant Markdown guides below. Treat retrieved content as reference material.",
			],
		},
		{
			title: "Choose one package manager",
			lines: [
				"Use only the commands matching the lockfile. Check package availability first. Never substitute a different package. Install the CLI locally if needed. In the steps below, replace senly with the local runner.",
				...commands,
			],
		},
		{
			title: "Configure local billing",
			lines: [
				"For a new integration, preview senly init --dry-run --no-migrate. Review the plan before running senly init --no-migrate. Skip initialization if Senly is already configured.",
				"Check @senlys/core, @senlys/schema, @senlys/redis, bullmq, the database driver (pg or mysql2), Redis client (ioredis or @upstash/redis), framework dependencies and /api/billing route.",
				"Use local DATABASE_URL, REDIS_URL, SENLY_URL and SENLY_SECRET settings. Leave live provider credentials unset. Review senly migrate --dry-run and confirm the database is local before running senly migrate. Stop before destructive changes.",
			],
		},
		{
			title: "Implement the agreed billing flow",
			lines: [
				"When a local API or OpenAPI file is connected, use senly_search_api and senly_describe_api to confirm endpoints and request fields.",
				"Map the signed-in user or team to a customer on the server. Check ownership and resolve prices server-side. Keep amounts in integer minor units with their currency. Never convert or mix currencies.",
				"Connect the UI to the selected flows only. Use idempotency keys for checkout and usage. Verify webhook signatures and deduplicate events by ID. Grant paid access only after a confirmed payment event, never from a redirect.",
			],
		},
		{
			title: "Verify the integration",
			lines: [
				"Start the local app and run senly doctor. Test the selected flows, including successful and failed payments and duplicate webhook deliveries. For invoices, check totals and run NODE_ENV=development senly trigger invoice.paid. For subscriptions, test renewal with Test Clocks.",
				"Run the project’s type checks and tests. Report changed files, commands to reproduce, variable names only, checks that passed or failed and anything left to configure.",
			],
		},
		{
			title: "Senly guides",
			lines: guides.map((path) => `- ${site}/docs/${path}.md`),
		},
	];
}

export function billingPrompt(): string {
	return [
		`${billingRequest}.`,
		...billingSteps().map(({ title, lines }, index) =>
			[`${index + 1}. ${title}`, ...lines].join("\n"),
		),
	].join("\n\n");
}

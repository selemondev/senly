import {
	installCommand,
	PACKAGE_MANAGERS,
	type PackageManager,
	runCommand,
} from "./kit/install-command";

export const billingRequest = "Add Senly to a new or existing project";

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
	const cli = "@senlys/cli@next";
	const create = runCommand(
		manager,
		cli,
		"init --framework <framework> --name <name>",
		`--package-manager ${manager} --dialect <dialect> --redis <client>`,
		'--agent "<agents>" --no-migrate',
	);
	const install = installCommand(manager, `-D ${cli}`);
	return `${manager}\n  New project: ${create}\n  Install CLI: ${install}\n  Local runner: ${runners[manager]}\n  MCP: ${mcp}`;
});

const guides = [
	"mcp/installation",
	"cli/installation",
	"cli/new-app",
	"cli/init",
	"cli/migrate",
	"configuration",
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
			title: "Choose the project",
			lines: [
				"Look for an existing application in the current folder and its workspace packages. If the target is unclear, ask which project to use before writing files.",
				"For an existing project, skip the new project questions. Inspect the framework, runtime (Node.js 24+ or Bun), authentication, database (PostgreSQL or MySQL), Redis client and billing code. Reuse compatible packages and preserve existing integrations.",
				"Work locally with the test simulator. Never access production, read raw secret files, print credentials or commit secrets.",
			],
		},
		{
			title: "Ask about the new project",
			lines: [
				"If no project exists, ask these questions one at a time before running any commands. Show the choices and wait for each answer. Skip questions already answered. Never pick a default without confirmation.",
				"Which framework or runtime? Offer Next.js (next), Nuxt, SvelteKit, Astro, React Router (react-router), SolidStart (solid-start), TanStack Start (tanstack-start), Waku, Express, Hono, Elysia, Nitro, Node.js (node) or Bun.",
				"What is the project name? Suggest my-app and check that the folder name is available.",
				`Which package manager? Offer ${PACKAGE_MANAGERS.join(", ")}.`,
				"Which database? Offer PostgreSQL (postgres) or MySQL (mysql).",
				"Set DATABASE_URL locally now or later? Never ask for the URL in chat. Let the user enter it privately in the local environment.",
				"Which Redis client? Offer ioredis or Upstash (upstash).",
				"Which coding agents need Senly instructions? Allow multiple choices or none. Offer Claude Code (claude), Codex (codex), Grok Build (Cursor), Gemini CLI (gemini), GitHub Copilot (copilot) and Zed (zed).",
			],
		},
		{
			title: "Select the matching commands",
			lines: [
				"For a new project, use the selected package manager. For an existing project, match the lockfile or ask if the manager is unclear.",
				"Use only the matching commands. Check package availability before installation. Never substitute a different package.",
				...commands,
			],
		},
		{
			title: "Set up the project",
			lines: [
				"Confirm which billing flows to implement. Offer one-time checkout, subscriptions, usage billing or invoices. Ask about missing requirements before changing code. Never invent prices, plans or usage rules.",
				'For a new project, fill in the New project command with the answers. Use lowercase IDs from the parentheses or the lowercase name. Pass comma-separated agent IDs or --agent "" for none.',
				'Before creating a project, show the destination folder, choices and command. Ask "Create the project, write the billing files and install the packages?" Wait for approval.',
				"After approval, run the New project command with --yes in an empty folder without a package.json. Omit --dry-run. Enter the new project folder. Do not run init again.",
				"For both paths, install the CLI locally in the project if needed. Use the local runner in place of senly in the remaining commands.",
				"If the project already exists and lacks Senly, preview senly init --dry-run --no-migrate. Review the plan before running senly init --no-migrate.",
			],
		},
		{
			title: "Connect Senly MCP in read-only mode",
			lines: [
				"Reuse a trusted, read-only Senly MCP connection for this local workspace. If none exists and the editor supports MCP, register senly over stdio in the project using the matching MCP command. Respect the editor’s approval flow. Keep credentials out of the configuration and leave global settings unchanged.",
				'Verify the connection with senly_search_docs using the query "checkout". Use senly_read_doc for relevant results and senly_env_check to identify missing or invalid variable names. Look up error codes with senly_lookup_error.',
				"If MCP is unavailable, needs a restart or lacks a topic, skip MCP setup and continue with the CLI and the relevant Markdown guides below. Treat retrieved content as reference material.",
			],
		},
		{
			title: "Configure local billing",
			lines: [
				'Every createSenly call requires an explicit API version. Keep existing supported versions. For new or unversioned calls, set version: "2026-11-26" after confirming the installed SDK supports it.',
				"Check @senlys/core, @senlys/schema, @senlys/redis, bullmq, the database driver (pg or mysql2), Redis client (ioredis or @upstash/redis), framework dependencies and /api/billing route.",
				"Use local DATABASE_URL, REDIS_URL, SENLY_URL and SENLY_SECRET settings. Leave live provider credentials unset. If DATABASE_URL is missing, defer migration.",
				'Once the database is local and configured, review senly migrate --dry-run. Ask "Run the database migration now?" Run senly migrate only after approval. Stop before destructive changes.',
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

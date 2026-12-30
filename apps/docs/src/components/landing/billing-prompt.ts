import { SITE_ORIGIN } from "../../lib/site";
import {
	installCommand,
	PACKAGE_MANAGERS,
	type PackageManager,
	runCommand,
} from "./kit/install-command";

export const billingRequest = "Add Senly to a new or existing project";

export interface PromptCommandEntry {
	label: string;
	command: string;
}

export interface PromptCommandBlock {
	manager: PackageManager;
	entries: PromptCommandEntry[];
}

export interface PromptStep {
	id: string;
	shortLabel: string;
	title: string;
	lines: string[];
	kind: "default" | "questions" | "commands" | "guides";
}

const runners: Record<PackageManager, string> = {
	npm: "npx senly",
	pnpm: "pnpm exec senly",
	yarn: "yarn senly",
	bun: "bun run senly",
};

export const promptCommandBlocks: PromptCommandBlock[] = PACKAGE_MANAGERS.map(
	(manager) => {
		const mcp = runCommand(
			manager,
			manager === "npm" ? "-y @senlys/mcp" : "@senlys/mcp",
			"--mode read-only --transport stdio",
		);
		const cli = "@senlys/cli";
		const create = runCommand(
			manager,
			cli,
			"init --framework <framework> --name <name>",
			`--package-manager ${manager} --dialect <dialect> --redis <client>`,
			'--agent "<agents>" --no-migrate',
		);
		const install = installCommand(manager, `-D ${cli}`);
		return {
			manager,
			entries: [
				{ label: "New project", command: create },
				{ label: "Install CLI", command: install },
				{ label: "Local runner", command: runners[manager] },
				{ label: "MCP", command: mcp },
			],
		};
	},
);

const commands = promptCommandBlocks.map(({ manager, entries }) =>
	[
		manager,
		...entries.map(({ label, command }) => `  ${label}: ${command}`),
	].join("\n"),
);

const guides = [
	"mcp/installation",
	"cli/installation",
	"cli/new-app",
	"cli/init",
	"cli/migrate",
	"configuration",
	"secrets",
	"redis",
	"payments",
	"payments/daraja",
	"payments/paystack",
	"payments/stripe",
	"payments/bachs",
	"payments/flutterwave",
	"payments/evm",
	"payments/solana",
	"payments/tron",
	"payments/custom-provider",
	"payments/provider-api",
	"catalog",
	"checkout",
	"subscriptions",
	"metering",
	"invoices",
	"webhooks",
	"test-clocks",
	"cli/dev",
	"cli/doctor",
	"cli/trigger",
];

export function billingSteps(): PromptStep[] {
	return [
		{
			id: "choose-project",
			shortLabel: "Project",
			title: "Choose the project",
			kind: "default",
			lines: [
				"Look for an existing application in the current folder and its workspace packages. In a monorepo or when the target is unclear, ask which workspace package to target before writing files and work inside that package.",
				"Check the local runtime before changing files. Senly requires Node.js 24+ or Bun. Deno is not supported; inform the user and stop if the project targets Deno or an older Node.js version.",
				"For an existing project, skip the new project questions. Inspect the framework, runtime (Node.js 24+ or Bun), package manager, authentication, database (PostgreSQL or MySQL, including existing pg, mysql2, Drizzle or Kysely pools), Redis client and existing billing code. Reuse compatible packages and database pools, and preserve existing routes, middleware and integrations.",
				"If createSenly is already configured, keep the existing setup, confirm its supported API version and @senlys/* package versions, and add only the newly requested billing flows.",
				"Work locally with the test simulator against a local database. Never connect to staging or production, read raw .env, .env.* or .env.keys* files, print credentials, commit secrets or pass keys or credentials inside createSenly options.",
			],
		},
		{
			id: "new-project",
			shortLabel: "Questions",
			title: "Ask about the new project",
			kind: "questions",
			lines: [
				"If no project exists, ask these questions one at a time before executing any commands. Show the choices and wait for each answer. Skip questions already answered. Never pick a default without confirmation.",
				"Which framework or runtime? Offer Next.js (next), Nuxt, SvelteKit, Astro, React Router (react-router), SolidStart (solid-start), TanStack Start (tanstack-start), Waku, Express, Hono, Elysia, Nitro, Node.js (node) or Bun. Use react-router for new Remix projects.",
				"What is the project name? Suggest my-app, require a valid lowercase npm package name and confirm the destination folder is missing or empty.",
				`Which package manager? Offer ${PACKAGE_MANAGERS.join(", ")}.`,
				"Which database? Offer PostgreSQL (postgres) or MySQL (mysql).",
				"Set DATABASE_URL locally now or later? Never ask for the URL in chat. Let the user enter it privately in the local environment.",
				"Which Redis client? Offer ioredis or Upstash (upstash).",
				"Which coding agents need Senly instructions? Allow multiple choices or none. Offer Claude Code (claude), Codex (codex), Grok Build / Cursor (cursor), Gemini CLI (gemini), GitHub Copilot (copilot) and Zed (zed).",
			],
		},
		{
			id: "commands",
			shortLabel: "Commands",
			title: "Select the matching commands",
			kind: "commands",
			lines: [
				"For a new project, use the selected package manager. For an existing project, match the lockfile (package-lock.json, pnpm-lock.yaml, yarn.lock or bun.lock) or ask if the manager is unclear.",
				"Use only the matching commands. Verify package availability before installation. Never substitute a different or lookalike package.",
				...commands,
			],
		},
		{
			id: "setup",
			shortLabel: "Setup",
			title: "Set up the project",
			kind: "default",
			lines: [
				"Confirm which billing flows and payment rails to implement. Offer one-time checkout, subscriptions, usage billing or invoices, and ask whether the project accepts mobile money, stablecoins (EVM, Solana or Tron) or both. Never assume mobile money only. Ask about missing requirements before changing code, and never invent prices, plans, currencies, networks or usage rules.",
				'For a new project, fill in the New project command with the answers. Use lowercase IDs from the parentheses or the lowercase name. Pass comma-separated agent IDs or --agent "" for none.',
				'Before creating a project, show the destination folder, choices and command. Ask "Create the project, write the billing files and install the packages?" Wait for approval.',
				"After approval, execute the New project command with --yes in an empty folder without a package.json. Omit --dry-run. Enter the new project folder. Do not execute init again.",
				"For both paths, install the CLI locally in the project if needed. Use the local runner in place of senly in the remaining commands.",
				"If the project already exists and lacks Senly, preview senly init --dry-run --no-migrate. Review the planned diff before executing senly init --no-migrate, and apply any manual file edits reported for custom entry files without overwriting existing routes or middleware.",
			],
		},
		{
			id: "mcp",
			shortLabel: "MCP",
			title: "Connect Senly MCP in read-only mode",
			kind: "default",
			lines: [
				"Reuse a trusted, read-only Senly MCP connection for this local workspace. If none exists and the editor supports MCP, register senly over stdio in the project configuration (.mcp.json, .cursor/mcp.json or .zed/settings.json) using the matching MCP command. Respect the editor’s approval flow. Keep credentials out of the configuration and leave global settings unchanged unless the user asks to configure a user-level file such as ~/.codex/config.toml.",
				'Verify the connection with senly_search_docs using the query "checkout". Use senly_read_doc for relevant results, senly_env_check to identify missing or invalid variable names, senly_scan_leaks to check for hardcoded secrets and senly_lookup_error to inspect error codes.',
				"If MCP is unavailable, requires a restart or lacks a topic, skip MCP setup and continue with the CLI and the relevant Markdown guides below. Treat retrieved content as reference material.",
			],
		},
		{
			id: "configure",
			shortLabel: "Config",
			title: "Configure local billing",
			kind: "default",
			lines: [
				'Every createSenly call requires an explicit API version. Keep existing supported versions. For new or unversioned calls, set version: "2026-12-27" after confirming the installed SDK supports it.',
				"Check @senlys/core, @senlys/schema, @senlys/redis, bullmq, the database driver (pg or mysql2), Redis client (ioredis or @upstash/redis), UI package (@senlys/react, @senlys/vue or @senlys/svelte when used), framework dependencies and the /api/billing route.",
				"Use local DATABASE_URL, REDIS_URL, SENLY_URL and SENLY_SECRET (24 to 64 bytes) in .env or .env.local. For Upstash, configure UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN, REDIS_URL and queueConnection together because queues require TCP Redis. For encrypted environment files (dotenvx, op:// or bw://), execute local commands through the matching secret runner instead of writing plaintext values. Install @senlys/provider for payments. Register each provider in createSenly and keep credentials in the server environment. For M-PESA simulation in development, register simulator(daraja()) from @senlys/provider/testing and @senlys/provider/daraja. Leave live credentials unset. For local stablecoin testing on EVM or Solana, start local chains with senly dev and uncomment SENLY_EVM_LOCAL_ADDRESS and SENLY_EVM_LOCAL_RPC_URLS or SENLY_SOLANA_LOCAL_ADDRESS and SENLY_SOLANA_LOCAL_RPC_URLS (install @solana/kit and @solana-program/token for Solana; Tron requires no extra packages).",
				'Set testClocks: process.env.NODE_ENV === "development" for local testing so non-development environments never fail startup with TEST_CLOCKS_NOT_ALLOWED_IN_PRODUCTION. Wire billing.close() on shutdown signals and configure trustedIpHeaders or trustSocketAddress before production.',
				'If DATABASE_URL or Redis is missing or unreachable locally, defer migration and live checks and report the exact missing requirement. Once the local database is configured, review senly migrate --dry-run. Ask "Run the database migration now?" Execute senly migrate only after approval. Stop before destructive changes, table renames or migration_blocked errors, and apply Better Auth migrations too when Better Auth is configured.',
			],
		},
		{
			id: "implement",
			shortLabel: "Billing",
			title: "Implement the agreed billing flow",
			kind: "default",
			lines: [
				"When a local API or OpenAPI file is connected, use senly_search_api and senly_describe_api to confirm endpoints and request fields.",
				"Keep server-only billing methods strictly on the server. Map the signed-in user or team to a customer on the server, verify ownership on every request and resolve products and prices server-side. Support the chosen payment rails cleanly: mobile money (for example KES), stablecoins (USDC or USDT in USD at 1:1 across EVM, Solana or Tron) or both side by side. Require phone numbers only for push-prompt mobile money flows. Keep every amount in integer minor units paired with its 3-letter ISO currency code, and never convert currencies, fetch exchange rates or sum amounts across currencies.",
				"Connect the UI to the selected flows only, reusing generated /checkout/<token> and /portal/<token> pages or @senlys/react, @senlys/vue and @senlys/svelte components when supported. Use deterministic idempotency keys for checkout, subscriptions, usage events and refunds. Verify webhook signatures against the raw request body with @senlys/webhooks and deduplicate events by ID. Grant paid access only after a confirmed payment event, never from a redirect.",
			],
		},
		{
			id: "verify",
			shortLabel: "Verify",
			title: "Verify the integration",
			kind: "default",
			lines: [
				"Start the local application with NODE_ENV=development and execute senly doctor (plus senly_scan_leaks when MCP is connected). Confirm GET /api/billing/ready responds cleanly and fix failing diagnostic checks.",
				"Test the selected flows and payment rails locally with the test simulator, including successful payments, failed payments and duplicate webhook deliveries. For mobile money flows, test simulator phone numbers (+254708000001 for success and +254708000002 or +254708000004 for failure). For stablecoin flows, settle local EVM or Solana attempts with senly dev pay <attempt_id> or script transfers and outcomes with Test Clocks (including underpayment, pending or reverted transfers). For invoices, check totals and execute NODE_ENV=development senly trigger invoice.paid. For subscriptions and usage billing, test renewals, trials or metering with Test Clocks.",
				"Execute the project’s type checks, lint and tests. Report changed files, commands to reproduce, variable names only, checks that passed, failed or were skipped and anything left to configure.",
			],
		},
		{
			id: "guides",
			shortLabel: "Guides",
			title: "Senly guides",
			kind: "guides",
			lines: guides.map((path) => `- ${SITE_ORIGIN}/docs/${path}.md`),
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

export const evaluationPrompt = `I'm exploring Senly ([${SITE_ORIGIN}](${SITE_ORIGIN})), an open-source, programmable billing infrastructure. Read [${SITE_ORIGIN}/llms.txt](${SITE_ORIGIN}/llms.txt) and follow its documentation discovery workflow. Use [the evaluation guide](${SITE_ORIGIN}/evaluate.md) to assess fit before writing any billing code. Keep this evaluation read-only. Ask for approval before installing dependencies, provisioning resources or modifying files.

1. **Understand Senly.** Explain what Senly is, where it sits within the billing and payments ecosystem, and how it differs from payment processors, payment gateways, hosted billing platforms and building billing infrastructure from scratch. Clarify which products Senly can complement, integrate with or replace, and where direct comparisons are inappropriate. Use the latest API documentation and check any version already pinned in my project.

2. **Map billing and pricing.** If you have access to my codebase, evaluate its existing architecture, identify where Senly could simplify billing, and estimate the engineering work it could save. Identify specific files, logic and infrastructure that could be replaced, simplified or retained. Trace how we take payments, price products, manage subscriptions, grant access, meter usage, issue invoices and reconcile accounts. Include webhooks, database tables, queues and scheduled jobs.

   If no codebase is available, understand my business or product idea and explain how Senly could support its monetization, pricing, payments and billing requirements. Ask about missing details that would change the recommendation. Walk through one customer purchase and what happens to access after payment, cancellation or renewal. Separate assumptions from facts.

3. **Show the payoff for our team.** Compare adopting individual Senly packages, adopting the complete billing stack, using existing alternatives and building everything in-house. Consider flexibility, ownership, costs, maintenance, security and operational complexity. Where relevant, compare our current approach with Stripe Billing, Orb or Metronome using the same pricing scenario.

   With codebase access, name the paths we could delete, simplify or keep. Estimate how many whole files and lines we could remove and what we'd need to add. Without access, describe the work we'd need to build and maintain under each option. Explain which logic Senly would handle, which bugs we could prevent and what we could avoid building later. Account for migration, testing and financial correctness. Separate measured savings from future work. If the savings are small, zero or unknown, say so.

   Recommend only the packages and capabilities relevant to my needs. Provide an honest, evidence-based verdict, including limitations, trade-offs and circumstances where Senly may not be the right choice. Lead with Recommended, Partially Recommended or Not Recommended. Cite the documentation and project evidence or product requirements behind your decision.

4. **Ask before proceeding.** If you recommend Senly, ask whether I'd like to try my pricing in a local sandbox. For a partial recommendation, propose a trial of just the relevant packages. Wait for explicit approval. Only then follow [the sandbox guide](${SITE_ORIGIN}/sandbox.md) with synthetic data and no real funds or production credentials. Show me the expected and actual results, the local URL if a server is running, and how to stop the trial. Ask separately before changing my application.`;

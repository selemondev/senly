import {
	installCommand,
	PACKAGE_MANAGERS,
	type PackageManager,
} from "./kit/install-command";

export const billingRequest = "Add Senly billing to my app";

const runners: Record<PackageManager, string> = {
	npm: "npx senly",
	pnpm: "pnpm exec senly",
	yarn: "yarn senly",
	bun: "bun run senly",
};

const installSteps = PACKAGE_MANAGERS.map(
	(manager) =>
		`- ${manager} | Install: \`${installCommand(manager, "-D @senlys/cli@next")}\` | Local runner: \`${runners[manager]}\``,
).join("\n");

const guides = [
	"",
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

export function billingPrompt(): string {
	const site =
		window.location.hostname === "senly.dev"
			? "https://senly.dev"
			: "https://beta.senly.dev";
	return [
		`${billingRequest}.`,
		"Keep the senly executable name unchanged.",
		"Read the Markdown guides listed at the end of this prompt before changing code. Work in the app package. Inspect `package.json`, the lockfile, existing Senly setup, the framework, auth, Node 24+ or Bun, PostgreSQL or MySQL, and Redis. Use only the local test simulator, with no production access and no real credentials. If billing already exists, reuse it and do not overwrite or reinitialize it. If pricing decisions are missing, ask for them and do not invent pricing.",
		"Use only the matching package manager row below, and never install all four. Prefer compatible versions already installed. Check package availability in the project registry first. If a package is unavailable, use an existing trusted workspace version, or ask for authorized package access and stop before making changes. Never use substitute packages. In later commands, replace `senly` with the matching local runner from that row.",
		installSteps,
		"For a fresh setup, preview with `senly init --dry-run --no-migrate`, review the output, and run `senly init --no-migrate`. That command installs `@senlys/core`, `@senlys/schema`, `@senlys/redis`, `bullmq`, the database package (`pg` or `mysql2`), the Redis package (`ioredis` or `@upstash/redis`), and applicable framework dependencies. Check the generated billing config and `/api/billing` route. Set `DATABASE_URL`, `REDIS_URL`, `SENLY_URL`, and `SENLY_SECRET` locally without printing or committing secrets. Leave live providers blank. Review `senly migrate --dry-run`, confirm the local database target, and run `senly migrate` for safe changes only.",
		"Map the authenticated user or team to a customer on the server and authorize access. Read prices on the server and pass integer minor units with a currency. Never convert or mix currencies. Implement checkout, recurring subscriptions, metered usage, and invoices, then connect the UI. Use idempotency keys for checkout and usage.",
		"Verify webhook signatures and deduplicate incoming events. Grant access only after a confirmed payment event, never after a redirect.",
		"Run `senly doctor` and start the app in development mode. Smoke test local billing with `NODE_ENV=development senly trigger invoice.paid` using the local runner.",
		"Verify successful and failed payments, subscription renewal with Test Clocks, duplicate webhook events, and invoice totals locally.",
		"Run type checks and tests before finishing. Report changed files, commands to reproduce, required environment variable names only, and unresolved items.",
		guides
			.map((path) => `- ${site}/docs${path ? `/${path}` : ""}.md`)
			.join("\n"),
	].join("\n\n");
}

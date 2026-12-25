import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const areas = {
	Webhooks: "webhook|webhooks",
	CLI: "cli|tunnel",
	Schema: "schema|schemas|schema-registry",
	Studio: "studio|studio-fixture|studio-reference",
	UI: "ui|ui-playground|react/vue/svelte|vue/svelte",
	Docs: "docs|documentation|website",
	Refunds: "refund|refunds|reversal|reversals",
	Subscriptions:
		"subscription|subscriptions|subscription-items|dunning|trial|trials",
	Invoices: "invoice|invoices|invoice-items|credit-note|credit-notes",
	Checkout: "checkout|checkout-fixture",
	"Customer portal": "customer-portal|portal",
	Customers: "customer|customers|customer-balance",
	Ledger: "ledger|split|splits|balance|balances",
	Usage: "usage|usage-records|usage-alerts|meter|meters|metering",
	Ingestion: "ingestion|mqtt",
	Pricing:
		"price|prices|pricing|discount|discounts|product|products|catalog|coupon|coupons|benefits",
	Email: "email|emails|smtp",
	API: "api|openapi|endpoint|endpoints",
	Database: "database|db|migration|migrations|postgresql|mysql|sqlite",
	Providers: "provider|providers",
	Plugins: "plugin|plugins",
	Redis: "redis",
	Security: "security|auth|authentication|api-keys",
	Logging: "logger|logging",
	Telemetry: "telemetry",
	"Test clocks": "test-clock|test-clocks",
	Jobs: "queue|job|jobs|worker|workers",
	MCP: "mcp",
	Agents: "agent|agents|x402|mandate|mandates",
	Machines: "machine|machines",
	React: "react",
	Vue: "vue",
	Svelte: "svelte",
	Nuxt: "nuxt",
	Errors: "error|errors",
	Sandbox: "sandbox",
	Billing: "billing|billing-core",
	Payments:
		"pay|payment|payments|payment-intent|payment-intents|payment-method|payment-methods|payout|payouts|daraja|mpesa|m-pesa|paybill|stk|c2b|b2c|stablecoin|stablecoins|callback|callbacks",
	Core: "core|senly|shared|std-env|idempotency",
	Repository: "ci|deps|release|lint|repo|repository|turborepo",
};

const byScope = new Map(
	Object.entries(areas).flatMap(([area, scopes]) =>
		scopes.split("|").map((name) => [name, area] as const),
	),
);

function pathArea(path: string) {
	const [, pkg, dir, domain] = path.split("/");
	if (pkg === "senly" || pkg === "core") {
		if (dir === "src" && domain && byScope.has(domain))
			return byScope.get(domain);
		const topic = path
			.split(/[/.]/)
			.slice(2)
			.find((part) => byScope.has(part));
		return (topic && byScope.get(topic)) || "Core";
	}
	if (/^(packages|apps)\//.test(path)) return byScope.get(pkg ?? "");
	if (path.startsWith("docs/")) return "Docs";
}

function classify(title: string, paths: string[]) {
	const scope = /^\w+\(([^)]+)\)/.exec(title)?.[1]?.toLowerCase();
	const area = scope && byScope.get(scope);
	if (area && area !== "Core") return area;
	const words = title
		.toLowerCase()
		.replace(/^\w+(?:\([^)]+\))?!?:\s*/, "")
		.split(/[^a-z0-9-]+/);
	for (const word of words) {
		const topic = byScope.get(word);
		if (topic && topic !== "Core" && topic !== "Repository") return topic;
		if (word === "repository" || word === "turborepo") return "Repository";
	}
	const votes = new Map<string, number>();
	for (const path of paths) {
		const topic = pathArea(path);
		if (topic) votes.set(topic, (votes.get(topic) ?? 0) + 1);
	}
	const best = [...votes].sort((a, b) => b[1] - a[1])[0]?.[0];
	return best || area || "Repository";
}

function git(...args: string[]) {
	return execFileSync("git", args, {
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
	}).trimEnd();
}

if (git("rev-parse", "--is-shallow-repository") === "true") {
	throw new Error(
		"The changelog needs the full Git history. Run git fetch --unshallow.",
	);
}

const refs = ["refs/remotes/origin/main", "refs/remotes/origin/dev"];

const history = git(
	"log",
	"--no-show-signature",
	"--no-renames",
	"--diff-merges=first-parent",
	"--name-only",
	"--format=%x00%H%x09%cs%x09%s%n%b%x00",
	...refs,
	"--",
);
const records = history.split("\0");
const commits = [];
for (let i = 1; i < records.length; i += 2) {
	const message = records[i];
	const paths = records[i + 1];
	if (!message || paths === undefined)
		throw new Error("Incomplete commit record.");
	const [header = "", firstLine] = message.split("\n", 2);
	const [hash, date, ...text] = header.split("\t");
	if (!hash || !date) throw new Error("Missing commit hash or date.");
	const subject = text.join("\t");
	const title = /^Merge pull request #\d+/.test(subject)
		? firstLine?.trim() || undefined
		: undefined;
	const area = classify(title ?? subject, paths.trim().split("\n"));
	commits.push({ hash, date, subject, title, area });
}
commits.sort((a, b) => b.date.localeCompare(a.date));
writeFileSync(
	new URL("../public/changelog/commits.json", import.meta.url),
	JSON.stringify(commits),
);

export const description =
	"Latest changes, improvements, and fixes across the Senly ecosystem.";

export type Update = {
	slug: string;
	date: string;
	category: string;
	title: string;
	summary: string;
	details: string[];
	href: string;
	guide: string;
	kind: "Feature" | "Fix" | "Breaking change";
	packages: [string, ...string[]];
};

type Version = `${number}.${number}.${number}`;
type Release = {
	version: Version | `${Version}-${string}`;
	unreleased: boolean;
	updates: Update[];
};

export const packageName = (name: string) => `@senlys/${name.toLowerCase()}`;

export const releases: Release[] = [
	{
		version: "1.0.0",
		unreleased: true,
		updates: [
			{
				slug: "portal-invoices",
				date: "2026-12-23",
				category: "Customer portal",
				title: "Invoice payments in the customer portal",
				summary:
					"After checkout in the customer portal, an invoice changes from Open to Paid and the Pay now button disappears.",
				details: [
					"Customers choose a default M-Pesa number for checkout.",
					"Holding Cancel plan starts a countdown with an Undo option.",
				],
				href: "/docs/customer-portal",
				guide: "Customer portal guide",
				kind: "Fix",
				packages: ["React", "Vue", "Svelte", "Nuxt"],
			},
			{
				slug: "mpesa-recovery",
				date: "2026-12-23",
				category: "Payments",
				title: "M-Pesa payment recovery",
				summary:
					"M-Pesa payments recover when a callback never arrives and the provider confirms the payment.",
				details: [
					"Confirmed M-Pesa numbers appear only once.",
					"Late payment confirmations leave a newer default number in place.",
				],
				href: "/docs/payments/methods",
				guide: "Payment methods",
				kind: "Fix",
				packages: ["Core", "Nuxt"],
			},
			{
				slug: "cli-billing-tasks",
				date: "2026-12-23",
				category: "CLI",
				title: "CLI billing task shortcut",
				summary:
					"Developers send a plain English billing request to a chosen coding agent through a CLI shortcut.",
				details: [
					"The CLI shows live progress and summarizes staged and untracked files.",
					"Canceling a run warns developers about partial edits.",
				],
				href: "/docs/cli/ai",
				guide: "Billing tasks in the CLI",
				kind: "Feature",
				packages: ["CLI"],
			},
			{
				slug: "schema-guard-limits",
				date: "2026-12-20",
				category: "Schema",
				title: "PostgreSQL guarded table name limits",
				summary:
					"The Senly Schema guardedTableNameLimit helper now matches PostgreSQL table name validation for freezeWhen.",
				details: [
					"Tables with delete guards allow 42 characters, and tables with only update guards allow 44 characters.",
					"Delete guards reserve space in the table name limit for a truncate trigger.",
				],
				href: "/docs/schema/tables/mutation-guards",
				guide: "Mutation guards",
				kind: "Fix",
				packages: ["Schema"],
			},
			{
				slug: "ui-tabs",
				date: "2026-12-20",
				category: "UI",
				title: "Sliding active tab indicator",
				summary:
					"TabsList in Vue and Svelte now displays a sliding active tab indicator that matches the React component.",
				details: [
					"Changing the active tab slides the indicator to the new selection.",
					"Resizing the active tab adjusts the indicator width and height.",
				],
				href: "/docs/senly-ui/components/tabs",
				guide: "Tabs reference",
				kind: "Feature",
				packages: ["UI"],
			},
			{
				slug: "guided-setup",
				date: "2026-12-18",
				category: "CLI",
				title: "Guided CLI project setup",
				summary:
					"Guided CLI setup supports fourteen project starters and lets developers review planned changes before writing files.",
				details: [
					"The CLI checks payment providers and aligns the billing schema.",
					"Setup detects the framework, package manager, database driver and coding agents.",
				],
				href: "/docs/cli/init",
				guide: "CLI setup guide",
				kind: "Feature",
				packages: ["CLI"],
			},
			{
				slug: "schema-visualizer",
				date: "2026-12-16",
				category: "Studio",
				title: "Schema visualizer in Studio",
				summary:
					"Studio adds a database schema visualizer for inspecting PostgreSQL and MySQL tables and their relationships.",
				details: [
					"Developers filter tables by schema, source or search and refresh metadata after migrations.",
					"Table diagrams show column types, key badges and a Keys only toggle.",
				],
				href: "/docs/studio/schema-visualizer",
				guide: "Schema visualizer guide",
				kind: "Feature",
				packages: ["Studio"],
			},
			{
				slug: "api-version",
				date: "2026-12-13",
				category: "API",
				title: "Explicit API version requirement",
				summary:
					"New Senly configurations require the version option in createSenly set to API version 2026-11-26.",
				details: [
					"Missing or unsupported API versions stop startup.",
					"TypeScript types now require a version option.",
				],
				href: "/docs/configuration",
				guide: "Configuration reference",
				kind: "Breaking change",
				packages: ["Core"],
			},
			{
				slug: "webhook-deliveries",
				date: "2026-12-11",
				category: "Webhooks",
				title: "Webhook signing, recovery and alerts",
				summary:
					"Webhook endpoints support optional Ed25519 signing alongside default Standard Webhooks HMAC signatures for billing event deliveries.",
				details: [
					"Failed deliveries retry with increasing delays and support delivery recovery.",
					"Webhook endpoints also support duplicate delivery detection and alerts.",
				],
				href: "/docs/webhooks",
				guide: "Webhook guide",
				kind: "Feature",
				packages: ["Core", "Webhooks"],
			},
		],
	},
];

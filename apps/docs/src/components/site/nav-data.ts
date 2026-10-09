/** Header link and menu trigger style, shared so every top-level item looks the same. */
export const NAV_ITEM_CLASS =
	"inline-flex items-center gap-1 rounded-md p-2 text-sm font-semibold text-fd-foreground/75 transition-colors hover:text-fd-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand aria-expanded:text-fd-foreground";

export type NavLinkId =
	| "ui"
	| "studio"
	| "schema"
	| "cli"
	| "plugins"
	| "ai"
	| "quickstart"
	| "checkout"
	| "migrations"
	| "test-payments"
	| "cli-reference"
	| "frameworks";

export interface NavLink {
	id: NavLinkId;
	text: string;
	description: string;
	url: string;
}

export interface NavMenuData {
	id: "product" | "docs";
	text: string;
	links: NavLink[];
}

export const NAV_MENUS: NavMenuData[] = [
	{
		id: "product",
		text: "Product",
		links: [
			{
				id: "ui",
				text: "UI",
				description: "Checkout, pricing, invoice and usage screens",
				url: "/ui",
			},
			{
				id: "studio",
				text: "Studio",
				description: "Customers, webhooks, usage meters and SQL",
				url: "/studio",
			},
			{
				id: "schema",
				text: "Schema",
				description: "Billing tables in PostgreSQL or MySQL",
				url: "/docs#create-the-tables",
			},
			{
				id: "cli",
				text: "CLI",
				description: "Setup, migrations, checks and payment logs",
				url: "/#cli",
			},
			{
				id: "plugins",
				text: "Plugins",
				description: "Sign-in and GitHub, Discord or Slack access",
				url: "/#ecosystem",
			},
			{
				id: "ai",
				text: "AI",
				description: "Senly rules and billing tasks for coding agents",
				url: "/docs/cli#agents",
			},
		],
	},
	{
		id: "docs",
		text: "Docs",
		links: [
			{
				id: "quickstart",
				text: "Quickstart",
				description: "Billing setup, tables, first checkout and Studio",
				url: "/docs",
			},
			{
				id: "checkout",
				text: "Checkout",
				description: "Subscription checkout and the redirect to pay",
				url: "/docs#start-a-checkout",
			},
			{
				id: "migrations",
				text: "Migrations",
				description: "Dry runs, data-loss guards and CI migrations",
				url: "/docs/cli#migrate",
			},
			{
				id: "test-payments",
				text: "Test payments",
				description: "Succeeded, failed and cancelled payments",
				url: "/docs/cli#trigger",
			},
			{
				id: "cli-reference",
				text: "CLI reference",
				description: "Eight commands, their flags and exit codes",
				url: "/docs/cli",
			},
			{
				id: "frameworks",
				text: "Frameworks",
				description: "Code for 15 frameworks, from Next.js to Hono",
				url: "/#frameworks",
			},
		],
	},
];

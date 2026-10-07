/** Header link and menu trigger style, shared so every top-level item looks the same. */
export const NAV_ITEM_CLASS =
	"inline-flex items-center gap-1 rounded-md p-2 text-sm font-semibold text-fd-foreground/75 transition-colors hover:text-fd-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand aria-expanded:text-fd-foreground";

export type NavLinkId =
	| "components"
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
				id: "components",
				text: "Components",
				description: "Checkout, pricing, invoice and usage screens",
				url: "/#components",
			},
			{
				id: "studio",
				text: "Studio",
				description: "Browse, edit and debug billing data locally",
				url: "/#studio",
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
				description: "Setup, migrations and test payments",
				url: "/#cli",
			},
			{
				id: "plugins",
				text: "Plugins",
				description: "Sign-in, Discord and Slack access, and more",
				url: "/#ecosystem",
			},
			{
				id: "ai",
				text: "AI",
				description: "Rules and billing tasks for coding agents",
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
				description: "Getting started with Senly",
				url: "/docs",
			},
			{
				id: "checkout",
				text: "Checkout",
				description: "Checkout setup and usage",
				url: "/docs#start-a-checkout",
			},
			{
				id: "migrations",
				text: "Migrations",
				description: "Database setup and migrations",
				url: "/docs/cli#migrate",
			},
			{
				id: "test-payments",
				text: "Test payments",
				description: "Test payment setup and usage",
				url: "/docs/cli#trigger",
			},
			{
				id: "cli-reference",
				text: "CLI reference",
				description: "Every command and flag",
				url: "/docs/cli",
			},
			{
				id: "frameworks",
				text: "Frameworks",
				description: "Integrate Senly with Next.js, Nuxt and more",
				url: "/#frameworks",
			},
		],
	},
];

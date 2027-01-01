import {
	BookOpen,
	BookText,
	Bot,
	Braces,
	ChartNoAxesColumn,
	CircleAlert,
	CreditCard,
	Database,
	DatabaseZap,
	FlaskConical,
	KeyRound,
	Layers,
	Link2,
	type LucideIcon,
	Mail,
	MemoryStick,
	MessageSquareText,
	PanelsTopLeft,
	Plug,
	PlugZap,
	Puzzle,
	ReceiptText,
	RefreshCw,
	Rocket,
	ScanSearch,
	Server,
	Settings2,
	SquareTerminal,
	UserRound,
	Webhook,
} from "lucide-react";

export interface NavLink {
	icon: LucideIcon;
	text: string;
	description: string;
	url: string;
}

export interface NavMenuData {
	id: "product" | "integrations" | "docs";
	text: string;
	groups: { title: string; links: NavLink[] }[];
}

const frameworks: NavLink = {
	icon: Layers,
	text: "Frameworks",
	description: "Find setup code by framework",
	url: "/#frameworks",
};

type NavItem = NavMenuData | { id: "use-cases"; text: string; url: string };

export const NAV_MENUS: NavItem[] = [
	{
		id: "product",
		text: "Product",
		groups: [
			{
				title: "Billing",
				links: [
					{
						icon: Link2,
						text: "Payment links",
						description: "Share a reusable checkout link",
						url: "/docs/payment-links",
					},
					{
						icon: RefreshCw,
						text: "Subscriptions",
						description: "Set up trials and renewals",
						url: "/docs/subscriptions",
					},
					{
						icon: ChartNoAxesColumn,
						text: "Usage billing",
						description: "Charge for events or API calls",
						url: "/docs/metering",
					},
					{
						icon: ReceiptText,
						text: "Invoices",
						description: "Create and email PDF invoices",
						url: "/docs/invoices",
					},
					{
						icon: UserRound,
						text: "Customer portal",
						description: "Give buyers access to purchases",
						url: "/docs/customer-portal",
					},
					{
						icon: KeyRound,
						text: "Benefits",
						description: "Grant credits, licenses and files",
						url: "/docs/benefits",
					},
				],
			},
			{
				title: "Developer tools",
				links: [
					{
						icon: PanelsTopLeft,
						text: "UI",
						description: "Preview pricing and checkout",
						url: "/ui",
					},
					{
						icon: ScanSearch,
						text: "Studio",
						description: "View customers and webhooks",
						url: "/studio",
					},
					{
						icon: Database,
						text: "Schema",
						description: "Explore billing tables",
						url: "/schema",
					},
					{
						icon: SquareTerminal,
						text: "CLI",
						description: "Set up billing from the terminal",
						url: "/cli",
					},
					{
						icon: Puzzle,
						text: "Plugins",
						description: "Link GitHub, Discord or Slack",
						url: "/#ecosystem",
					},
					{
						icon: Bot,
						text: "Coding agents",
						description: "Install billing rules and skills",
						url: "/docs/cli/agents",
					},
				],
			},
		],
	},
	{
		id: "docs",
		text: "Docs",
		groups: [
			{
				title: "Guides",
				links: [
					{
						icon: Rocket,
						text: "Quickstart",
						description: "Install Senly and test a payment",
						url: "/docs",
					},
					frameworks,
					{
						icon: CreditCard,
						text: "Checkout",
						description: "Start a checkout session",
						url: "/docs/checkout",
					},
					{
						icon: DatabaseZap,
						text: "Migrations",
						description: "Review database changes",
						url: "/docs/cli/migrate",
					},
					{
						icon: FlaskConical,
						text: "Test payments",
						description: "Simulate payments and failures",
						url: "/docs/cli/trigger",
					},
					{
						icon: Webhook,
						text: "Webhooks",
						description: "Receive and verify billing events",
						url: "/docs/webhooks",
					},
				],
			},
			{
				title: "Reference",
				links: [
					{
						icon: Braces,
						text: "API reference",
						description: "Find endpoints and parameters",
						url: "/docs/api",
					},
					{
						icon: PlugZap,
						text: "Provider API",
						description: "Build a payment adapter",
						url: "/docs/payments/provider-api",
					},
					{
						icon: BookOpen,
						text: "CLI reference",
						description: "Check commands and flags",
						url: "/docs/cli",
					},
					{
						icon: Plug,
						text: "MCP",
						description: "Use billing tools in an editor",
						url: "/docs/mcp",
					},
					{
						icon: Settings2,
						text: "Configuration",
						description: "Check options and default values",
						url: "/docs/configuration",
					},
					{
						icon: CircleAlert,
						text: "Error codes",
						description: "Find the cause of a failed request",
						url: "/docs/errors",
					},
					{
						icon: BookText,
						text: "Glossary",
						description: "Look up billing terms and IDs",
						url: "/docs/glossary",
					},
				],
			},
		],
	},
	{
		id: "integrations",
		text: "Integrations",
		groups: [
			{
				title: "Services",
				links: [
					{
						icon: CreditCard,
						text: "Payment providers",
						description: "Accept mobile money or stablecoins",
						url: "/docs/payments",
					},
					{
						icon: Mail,
						text: "Email providers",
						description: "Send invoices and reminders",
						url: "/docs/email",
					},
					{
						icon: MessageSquareText,
						text: "SMS providers",
						description: "Text receipts and reminders",
						url: "/docs/sms",
					},
					{
						icon: KeyRound,
						text: "Better Auth",
						description: "Link users to billing customers",
						url: "/docs/plugins/built-in/better-auth",
					},
					{
						icon: Puzzle,
						text: "Plugins",
						description: "Add event hooks and API endpoints",
						url: "/docs/plugins",
					},
				],
			},
			{
				title: "Application stack",
				links: [
					frameworks,
					{
						icon: Database,
						text: "PostgreSQL",
						description: "Store billing records with pg",
						url: "/docs/database/postgresql",
					},
					{
						icon: Server,
						text: "MySQL",
						description: "Store billing records with mysql2",
						url: "/docs/database/mysql",
					},
					{
						icon: MemoryStick,
						text: "Redis",
						description: "Run jobs and enforce rate limits",
						url: "/docs/redis",
					},
				],
			},
		],
	},
	{ id: "use-cases", text: "Use cases", url: "/#industries" },
];

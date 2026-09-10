import {
	BookOpen,
	Boxes,
	CreditCard,
	Database,
	FileText,
	Gauge,
	Gift,
	LayoutDashboard,
	ListTree,
	Percent,
	Receipt,
	RefreshCw,
	Repeat,
	ScrollText,
	Search,
	ShoppingCart,
	Tag,
	Terminal,
	Users,
	Wallet,
	Webhook,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

/**
 * The sidebar's information architecture, in the spec's order: domain groups
 * first (the money -> the machine -> the metal), the raw database lane last.
 *
 * `to` is set only for surfaces that exist today. Everything else carries the
 * phase that builds it and renders disabled — the nav doubles as the roadmap
 * instead of linking to screens that would lie about being implemented.
 */
export type NavItem = {
	id: string;
	label: string;
	icon: LucideIcon;
	to?: string;
	phase?: number;
};

export type NavGroup = { id: string; label?: string; items: NavItem[] };

export const NAV_GROUPS: NavGroup[] = [
	{
		id: "root",
		items: [
			{ id: "overview", label: "Overview", icon: LayoutDashboard, to: "/" },
		],
	},
	{
		// Every resource Senly exposes over its API lives here, in the order the
		// API reference documents them: money first, then the machinery around
		// it. Grouping by internal subsystem (Catalog/Payments/Billing) split
		// pages that a developer reaches for together.
		id: "api",
		label: "API",
		items: [
			{ id: "customers", label: "Customers", icon: Users, phase: 2 },
			{ id: "products", label: "Products", icon: Boxes, phase: 4 },
			{ id: "prices", label: "Prices", icon: Tag, phase: 4 },
			{ id: "discounts", label: "Discounts", icon: Percent, phase: 4 },
			{
				id: "payment-intents",
				label: "Payment Intents",
				icon: CreditCard,
				phase: 3,
			},
			{ id: "transactions", label: "Transactions", icon: RefreshCw, phase: 3 },
			{ id: "receipts", label: "Receipts", icon: Receipt, phase: 3 },
			{
				id: "payment-methods",
				label: "Payment Methods",
				icon: Wallet,
				phase: 3,
			},
			{ id: "subscriptions", label: "Subscriptions", icon: Repeat, phase: 5 },
			{ id: "invoices", label: "Invoices", icon: FileText, phase: 5 },
			{ id: "checkout", label: "Checkout", icon: ShoppingCart, phase: 5 },
			{ id: "usage", label: "Usage", icon: Gauge, phase: 5 },
			{ id: "benefits", label: "Benefits", icon: Gift, phase: 5 },
			{ id: "events", label: "Events", icon: ListTree, phase: 3 },
			{ id: "webhooks", label: "Webhooks", icon: Webhook, phase: 3 },
			{
				id: "api-reference",
				label: "API Reference",
				icon: BookOpen,
				phase: 9,
			},
		],
	},
	{
		// The running system rather than the API surface: what it did and what
		// it is doing.
		id: "system",
		label: "System",
		items: [
			{ id: "logs", label: "Logs", icon: ScrollText, phase: 3 },
			{ id: "jobs", label: "Jobs", icon: Search, phase: 6 },
		],
	},
	{
		id: "database",
		label: "Database",
		items: [
			{ id: "tables", label: "Tables", icon: Database, to: "/database" },
			{ id: "sql", label: "SQL", icon: Terminal, phase: 8 },
		],
	},
];

export const routableNavItems = (): NavItem[] => {
	const routable: NavItem[] = [];
	for (const group of NAV_GROUPS) {
		for (const item of group.items) {
			if (item.to !== undefined) routable.push(item);
		}
	}
	return routable;
};

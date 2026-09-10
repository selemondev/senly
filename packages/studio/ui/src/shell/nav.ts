import {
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
			{ id: "customers", label: "Customers", icon: Users, phase: 2 },
		],
	},
	{
		id: "catalog",
		label: "Catalog",
		items: [
			{ id: "products", label: "Products", icon: Boxes, phase: 4 },
			{ id: "prices", label: "Prices", icon: Tag, phase: 4 },
			{ id: "discounts", label: "Discounts", icon: Percent, phase: 4 },
		],
	},
	{
		id: "payments",
		label: "Payments",
		items: [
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
		],
	},
	{
		id: "billing",
		label: "Billing",
		items: [
			{ id: "subscriptions", label: "Subscriptions", icon: Repeat, phase: 5 },
			{ id: "invoices", label: "Invoices", icon: FileText, phase: 5 },
			{ id: "checkout", label: "Checkout", icon: ShoppingCart, phase: 5 },
			{ id: "usage", label: "Usage", icon: Gauge, phase: 5 },
			{ id: "benefits", label: "Benefits", icon: Gift, phase: 5 },
		],
	},
	{
		id: "system",
		label: "System",
		items: [
			{ id: "events", label: "Events", icon: ListTree, phase: 3 },
			{ id: "webhooks", label: "Webhooks", icon: Webhook, phase: 3 },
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

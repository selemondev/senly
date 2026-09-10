import {
	BookOpen,
	Database,
	LayoutDashboard,
	ScrollText,
	Search,
	Terminal,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

/**
 * The sidebar's information architecture: Overview, then every API resource,
 * then the running system, then the raw database lane.
 *
 * `to` is set only for surfaces that exist today. Everything else carries the
 * phase that builds it and renders disabled — the nav doubles as the roadmap
 * instead of linking to screens that would lie about being implemented.
 *
 * `icon` is optional on purpose: the API list is a long, uniform index of
 * resources, and sixteen icons there read as noise rather than navigation.
 */
export type NavItem = {
	id: string;
	label: string;
	icon?: LucideIcon;
	to?: string;
	phase?: number;
	/** Leaves the control plane for a separate surface (the docs site). */
	external?: boolean;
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
			{ id: "customers", label: "Customers", to: "/customers" },
			{ id: "products", label: "Products", phase: 4 },
			{ id: "prices", label: "Prices", phase: 4 },
			{ id: "discounts", label: "Discounts", phase: 4 },
			{ id: "payment-intents", label: "Payment Intents", phase: 3 },
			{ id: "transactions", label: "Transactions", phase: 3 },
			{ id: "receipts", label: "Receipts", phase: 3 },
			{ id: "payment-methods", label: "Payment Methods", phase: 3 },
			{ id: "subscriptions", label: "Subscriptions", phase: 5 },
			{ id: "invoices", label: "Invoices", phase: 5 },
			{ id: "checkout", label: "Checkout", phase: 5 },
			{ id: "usage", label: "Usage", phase: 5 },
			{ id: "benefits", label: "Benefits", phase: 5 },
			{ id: "events", label: "Events", phase: 3 },
			{ id: "webhooks", label: "Webhooks", phase: 3 },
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
	{
		// The reference is a different kind of surface: a documentation site
		// generated from the connected instance's OpenAPI document, not a
		// control-plane page. It sits last, is marked as leaving the app, and
		// resolves its href at render time because the destination lives on
		// the connector and needs this run's pairing fragment.
		id: "reference",
		items: [
			{
				id: "api-reference",
				label: "API Reference",
				icon: BookOpen,
				external: true,
			},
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

import type { LetterKey } from "@tanstack/react-hotkeys";
import type { AnyRouter } from "@tanstack/react-router";
import type {
	ForwardRefExoticComponent,
	HTMLAttributes,
	RefAttributes,
} from "react";

import { BadgePercentIcon } from "../icons/badge-percent";
import { BookTextIcon } from "../icons/book-text";
import { BoxIcon } from "../icons/box";
import { CartIcon } from "../icons/cart";
import { ClockIcon } from "../icons/clock";
import { CreditCardIcon } from "../icons/credit-card";
import { DollarSignIcon } from "../icons/dollar-sign";
import { FileTextIcon } from "../icons/file-text";
import { GaugeIcon } from "../icons/gauge";
import { HistoryIcon } from "../icons/history";
import { LayoutGridIcon } from "../icons/layout-grid";
import { ReceiptIcon } from "../icons/receipt";
import { RefreshCWIcon } from "../icons/refresh-cw";
import { TerminalIcon } from "../icons/terminal";
import { TicketIcon } from "../icons/ticket";
import { TimerIcon } from "../icons/timer";
import { TrendingUpDownIcon } from "../icons/trending-up-down";
import { UsersIcon } from "../icons/users";
import { WalletIcon } from "../icons/wallet";
import { WebhookIcon } from "../icons/webhook";
import { ZapIcon } from "../icons/zap";
import { shortId } from "../lib/domain-format";

export type NavIconHandle = {
	startAnimation: () => void;
	stopAnimation: () => void;
};

export type NavIcon = ForwardRefExoticComponent<
	HTMLAttributes<HTMLDivElement> & {
		size?: number;
	} & RefAttributes<NavIconHandle>
>;

export type NavItem = {
	id: string;
	label: string;
	icon: NavIcon;
	to?: string;
	external?: boolean;
	goKey?: LetterKey;
	alsoOwns?: readonly string[];
};

export type NavGroup = { id: string; label?: string; items: NavItem[] };

export const NAV_GROUPS: NavGroup[] = [
	{
		// Every resource Senly exposes over its API lives here, in the order the
		// API reference documents them: money first, then the machinery around
		// it. Grouping by internal subsystem (Catalog/Payments/Billing) split
		// pages that a developer reaches for together.
		id: "api",
		label: "API",
		items: [
			{
				id: "customers",
				label: "Customers",
				icon: UsersIcon,
				to: "/customers",
				goKey: "C",
			},
			{
				id: "products",
				label: "Products",
				icon: BoxIcon,
				to: "/products",
				goKey: "P",
			},
			{
				id: "prices",
				label: "Prices",
				icon: DollarSignIcon,
				to: "/prices",
				goKey: "R",
			},
			{
				id: "discounts",
				label: "Discounts",
				icon: BadgePercentIcon,
				to: "/discounts",
				goKey: "D",
			},
			{
				id: "payment-intents",
				label: "Payment intents",
				icon: CreditCardIcon,
				to: "/payment-intents",
				goKey: "A",
			},
			{
				id: "transactions",
				label: "Transactions",
				icon: TrendingUpDownIcon,
				to: "/transactions",
				goKey: "T",
			},
			{
				id: "receipts",
				label: "Receipts",
				icon: ReceiptIcon,
				to: "/receipts",
				goKey: "V",
			},
			{
				id: "payment-methods",
				label: "Payment methods",
				icon: WalletIcon,
				to: "/payment-methods",
				goKey: "M",
			},
			{
				id: "subscriptions",
				label: "Subscriptions",
				icon: RefreshCWIcon,
				to: "/subscriptions",
				goKey: "S",
			},
			{
				id: "invoices",
				label: "Invoices",
				icon: FileTextIcon,
				to: "/invoices",
				goKey: "I",
			},
			{
				id: "checkout",
				label: "Checkout",
				icon: CartIcon,
				to: "/checkout-sessions",
				goKey: "O",
			},
			{
				id: "usage",
				label: "Usage",
				icon: GaugeIcon,
				to: "/meters",
				goKey: "U",
				alsoOwns: ["/usage-events"],
			},
			{
				id: "benefits",
				label: "Benefits",
				icon: TicketIcon,
				to: "/benefits",
				goKey: "N",
				alsoOwns: ["/benefit-grants"],
			},
			{
				id: "events",
				label: "Events",
				icon: ZapIcon,
				to: "/events",
				goKey: "E",
			},
			{
				id: "webhooks",
				label: "Webhooks",
				icon: WebhookIcon,
				to: "/webhooks",
				goKey: "W",
				alsoOwns: ["/webhook-deliveries"],
			},
		],
	},
	{
		// The running system rather than the API surface: what it did and what
		// it is doing.
		id: "system",
		label: "System",
		items: [
			{ id: "logs", label: "Logs", icon: HistoryIcon, to: "/logs", goKey: "L" },
			// Hidden by the shell while the app reports test clocks off.
			{
				id: "test-clocks",
				label: "Test clocks",
				icon: ClockIcon,
				to: "/test-clocks",
				goKey: "K",
			},
			// Hidden by the shell while the connector reports no job queues.
			{ id: "jobs", label: "Jobs", icon: TimerIcon, to: "/jobs", goKey: "J" },
		],
	},
	{
		id: "database",
		label: "Database",
		items: [
			{
				id: "tables",
				label: "Tables",
				icon: LayoutGridIcon,
				to: "/database",
				goKey: "B",
			},
			{
				id: "sql",
				label: "SQL",
				icon: TerminalIcon,
				to: "/database/console",
				goKey: "Q",
			},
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
				icon: BookTextIcon,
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

/**
 * Which nav destination the current path belongs to, or `undefined` for a
 * path no item owns.
 *
 * A section stays lit while the reader is anywhere inside it — the explorer
 * navigates to `/database/<table>` and Tables must not un-highlight there —
 * so membership is a prefix test. But once one destination sits under
 * another (`/database/console` under `/database`) a path matches two items,
 * and two lit rows read as broken, so the longest match wins.
 *
 * The search runs over {@link routableNavItems}, deliberately: any item
 * with a `to` takes part, so a future destination nested under an existing
 * one is disambiguated by being in the nav at all, with nothing to
 * register. `/` is exact-matched or it would own every route. `alsoOwns`
 * lights an item on a sibling route, such as a tab that is its own page.
 */
export const activeNavTo = (pathname: string): string | undefined => {
	let active: string | undefined;
	let matched = 0;
	for (const item of routableNavItems()) {
		const to = item.to;
		if (to === undefined) continue;
		for (const path of [to, ...(item.alsoOwns ?? [])]) {
			const inside =
				path === "/"
					? pathname === "/"
					: pathname === path || pathname.startsWith(`${path}/`);
			if (inside && path.length > matched) {
				active = to;
				matched = path.length;
			}
		}
	}
	return active;
};

const JOBS_TAB_TITLES: Record<string, string> = {
	runs: "Runs",
	errors: "Errors",
	metrics: "Metrics",
	schedulers: "Schedulers",
};

/** Sibling routes shown as a tab of their nav item, titled under it: `Grants · Benefits`. */
const SIBLING_TAB_TITLES: Record<string, string> = {
	"/benefit-grants": "Grants",
};

const siblingTab = (
	pathname: string,
): { path: string; title: string } | undefined => {
	for (const [path, title] of Object.entries(SIBLING_TAB_TITLES)) {
		if (pathname === path || pathname.startsWith(`${path}/`)) {
			return { path, title };
		}
	}
	return undefined;
};

const decodeSegment = (segment: string): string => {
	try {
		return decodeURIComponent(segment);
	} catch {
		return segment;
	}
};

/** What follows a section's own path, most specific first: a table name whole, a Jobs tab by name, a record id shortened. */
const sectionTitleParts = (to: string, rest: string): string[] => {
	if (to === "/database") return [rest];
	if (to === "/jobs") {
		const [tab = "", , id] = rest.split("/");
		const title = JOBS_TAB_TITLES[tab];
		if (title !== undefined) {
			return id === undefined ? [title] : [shortId(decodeSegment(id)), title];
		}
	}
	return [shortId(rest)];
};

/**
 * The tab title for a path, most specific part first so a row of tabs stays
 * tellable apart when they truncate: `cus_1a2b…9f0c · Customers · Senly Studio`.
 *
 * The section is the nav destination that owns the path (the same match
 * that lights the rail), and whatever path follows it leads. Under a domain
 * section that is a record id, shortened the way the tables show it so the
 * section name survives the tab's truncation; under the database explorer it
 * is a table name, kept whole; under Jobs it is the tab, led by the job id on
 * a job's page. A path only an `alsoOwns` claims is titled as its tab under
 * the item when it has one (`/benefit-grants` reads `Grants · Benefits`) and
 * otherwise falls back to its own first segment, so
 * `/webhook-deliveries/<id>` still names what it is. A path
 * {@link isUnmatched} flags is titled as not found instead.
 */
export const pageTitle = (
	pathname: string,
	{ notFound = false }: { notFound?: boolean } = {},
): string => {
	if (notFound) return "Page not found · Senly Studio";
	const parts: string[] = [];
	const to = activeNavTo(pathname);
	const item = routableNavItems().find((entry) => entry.to === to);
	const tab = siblingTab(pathname);
	// A sibling path an item also owns is not under its `to`, so it is titled
	// as the item's tab or falls through to its own section name.
	if (
		to !== undefined &&
		item !== undefined &&
		(to === "/" || pathname === to || pathname.startsWith(`${to}/`))
	) {
		const rest = pathname.slice(to.length).replace(/^\/+|\/+$/g, "");
		if (rest !== "") parts.push(...sectionTitleParts(to, rest));
		parts.push(item.label);
	} else if (item !== undefined && tab !== undefined) {
		const rest = pathname.slice(tab.path.length).replace(/^\/+|\/+$/g, "");
		if (rest !== "") parts.push(shortId(rest));
		parts.push(tab.title, item.label);
	} else {
		const [section, ...rest] = pathname
			.split("/")
			.filter((part) => part !== "");
		if (rest.length > 0) parts.push(shortId(rest.join("/")));
		if (section !== undefined) {
			const words = section.replaceAll("-", " ");
			parts.push(words.charAt(0).toUpperCase() + words.slice(1));
		}
	}
	parts.push("Senly Studio");
	return parts.join(" · ");
};

export const isUnmatched = (
	router: Pick<AnyRouter, "getMatchedRoutes">,
	pathname: string,
): boolean => {
	const [, rawParams, found] = router.getMatchedRoutes(pathname);
	return found === undefined || rawParams["**"] !== undefined;
};

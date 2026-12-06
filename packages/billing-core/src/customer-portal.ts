import { formatMoney, money, parseCurrency } from "@senly/shared";

import type { UsageChartDatum, UsageChartSeries } from "./chart/types";
import type { CheckoutSavedMethod } from "./checkout";
import type { CheckoutClient } from "./checkout-client-store";
import type { PricingInterval, PricingPlan } from "./pricing-table";
import { fill, plural } from "./template";

export type CustomerPortalSubscriptionStatus =
	| "active"
	| "trialing"
	| "past_due"
	| "canceled";

export type CustomerPortalBillingInterval = "day" | "week" | "month" | "year";

/** Maps a Senly price `billing_interval` (`DAY`, `WEEK`, `MONTH`, `YEAR`) to a portal interval. */
export function portalBillingInterval(
	raw: string | null | undefined,
): CustomerPortalBillingInterval {
	switch (raw) {
		case "DAY":
			return "day";
		case "WEEK":
			return "week";
		case "YEAR":
			return "year";
		default:
			return "month";
	}
}

export type CustomerPortalInvoiceStatus = "paid" | "open" | "overdue" | "void";

export type CustomerPortalSection =
	| "overview"
	| "plans"
	| "payment-methods"
	| "invoices"
	| "usage";

export type CustomerPortalCustomer = {
	name: string;
	email: string;
};

export type CustomerPortalSubscription<Node = string> = {
	planName: string;
	status: CustomerPortalSubscriptionStatus;
	amount: Node;
	interval: CustomerPortalBillingInterval;
	/** Number of intervals between charges; `3` with `month` bills every 3 months. Defaults to 1. */
	intervalCount?: number;
	renewsOn?: string;
	trialEndsOn?: string;
	cancelAtPeriodEnd?: boolean;
};

export type CustomerPortalNetwork<Node = string> = {
	label: string;
	logo?: Node;
};

export type CustomerPortalPaymentMethod<Node = string> = {
	id?: string;
	label?: string;
	network?: CustomerPortalNetwork<Node>;
	detail?: string;
	isDefault?: boolean;
	chargeable?: boolean;
	currency?: string;
};

export type CustomerPortalBalance = {
	currency: string;
	amount: number;
};

export type CustomerPortalBalancesInput =
	| Readonly<Record<string, number>>
	| readonly CustomerPortalBalance[];

export type CustomerPortalBalanceLine = {
	currency: string;
	amount: number;
	formatted: string;
};

/** Resolves a `CheckoutClient` for paying an open invoice in the portal. */
export type CustomerPortalInvoiceCheckout = (
	invoiceId: string,
) => Promise<CheckoutClient>;

export type CustomerPortalInvoice<Node = string> = {
	id: string;
	number: string;
	date: string;
	dueDate?: string;
	amount: Node;
	status: CustomerPortalInvoiceStatus;
};

export type CustomerPortalUpcomingInvoice<Node = string> = {
	date: string;
	amount: Node;
	lines?: { label: string; amount: Node }[];
};

export type CustomerPortalUsageHistory = {
	data: UsageChartDatum[];
	series: UsageChartSeries[];
};

export type CustomerPortalBillingDetails = {
	name: string;
	email: string;
	phone?: string;
	address?: string;
};

export type CustomerPortalInvoiceSummary<Node = string> = {
	paidThisYear: Node;
	paidCount?: number;
	outstanding?: Node;
	openCount?: number;
};

export type CustomerPortalInvoiceFilter = "all" | "paid" | "open";

export type CustomerPortalLabels = {
	overview: string;
	plans: string;
	paymentMethods: string;
	invoices: string;
	usage: string;
	navigation: string;
	back: string;
	currentPlan: string;
	paymentMethod: string;
	recentInvoices: string;
	viewAll: string;
	changePlan: string;
	choosePlan: string;
	cancelPlan: string;
	resumePlan: string;
	updatePaymentMethod: string;
	addPaymentMethod: string;
	defaultMethod: string;
	noPlan: string;
	noPlanDescription: string;
	noPaymentMethod: string;
	noInvoices: string;
	noUsage: string;
	viewInvoice: string;
	billedAnnually: string;
	subscribe: string;
	currentPlanBadge: string;
	perDay: string;
	perWeek: string;
	perMonth: string;
	perYear: string;
	perDays: string;
	perWeeks: string;
	perMonths: string;
	perYears: string;
	checkout: string;
	closeCheckout: string;
	subtotal: string;
	totalDueToday: string;
	payWith: string;
	holdToCancel: string;
	cancelPending: string;
	holdHint: string;
	undo: string;
	upcomingInvoice: string;
	nextCharge: string;
	usageThisPeriod: string;
	viewUsage: string;
	comparePlans: string;
	feature: string;
	included: string;
	notIncluded: string;
	makeDefault: string;
	removeMethod: string;
	holdToRemove: string;
	removePending: string;
	billingDetails: string;
	editBillingDetails: string;
	billingName: string;
	billingEmail: string;
	billingPhone: string;
	billingAddress: string;
	invoiceFilter: string;
	filterAll: string;
	filterPaid: string;
	filterOpen: string;
	invoiceNumber: string;
	invoiceDue: string;
	invoiceAmount: string;
	invoiceStatusLabel: string;
	payNow: string;
	paidThisYear: string;
	outstanding: string;
	nextInvoice: string;
	paidInvoicesOne: string;
	paidInvoices: string;
	openInvoicesOne: string;
	openInvoices: string;
	noOpenInvoices: string;
	billingPeriod: string;
	usageHistory: string;
	usageCharges: string;
	balances: string;
	poweredBy: string;
	portalLoadingMessage: string;
	portalExpiredMessage: string;
	portalLoadErrorMessage: string;
	portalRetryLabel: string;
};

export const defaultCustomerPortalLabels: CustomerPortalLabels = {
	overview: "Overview",
	plans: "Plans",
	paymentMethods: "Payment methods",
	invoices: "Invoices",
	usage: "Usage",
	navigation: "Billing sections",
	back: "Back to overview",
	currentPlan: "Current plan",
	paymentMethod: "Payment method",
	recentInvoices: "Recent invoices",
	viewAll: "View all",
	changePlan: "Change plan",
	choosePlan: "Choose a plan",
	cancelPlan: "Cancel plan",
	resumePlan: "Resume plan",
	updatePaymentMethod: "Update",
	addPaymentMethod: "Add payment method",
	defaultMethod: "Default",
	noPlan: "No active plan",
	noPlanDescription: "Pick a plan to get started.",
	noPaymentMethod: "No payment method on file",
	noInvoices: "No invoices yet",
	noUsage: "No usage this period",
	viewInvoice: "View",
	billedAnnually: "Billed annually",
	subscribe: "Subscribe",
	currentPlanBadge: "Current plan",
	perDay: "/ day",
	perWeek: "/ week",
	perMonth: "/ month",
	perYear: "/ year",
	perDays: "/ {count} days",
	perWeeks: "/ {count} weeks",
	perMonths: "/ {count} months",
	perYears: "/ {count} years",
	checkout: "Checkout",
	closeCheckout: "Close checkout",
	subtotal: "Subtotal",
	totalDueToday: "Total due today",
	payWith: "Pay with",
	holdToCancel: "Hold to cancel",
	cancelPending: "Plan will be canceled. Press Undo to keep it.",
	holdHint: "Press and hold to confirm",
	undo: "Undo",
	upcomingInvoice: "Upcoming invoice",
	nextCharge: "Next charge on",
	usageThisPeriod: "Usage this period",
	viewUsage: "View usage",
	comparePlans: "Compare plans",
	feature: "Feature",
	included: "Included",
	notIncluded: "Not included",
	makeDefault: "Make default",
	removeMethod: "Remove",
	holdToRemove: "Hold to remove",
	removePending: "Payment method will be removed. Press Undo to keep it.",
	billingDetails: "Billing details",
	editBillingDetails: "Edit",
	billingName: "Name",
	billingEmail: "Email",
	billingPhone: "Phone",
	billingAddress: "Address",
	invoiceFilter: "Filter invoices",
	filterAll: "All",
	filterPaid: "Paid",
	filterOpen: "Open",
	invoiceNumber: "Number",
	invoiceDue: "Due",
	invoiceAmount: "Amount",
	invoiceStatusLabel: "Status",
	payNow: "Pay now",
	paidThisYear: "Total paid this year",
	outstanding: "Outstanding",
	nextInvoice: "Next invoice",
	paidInvoicesOne: "1 paid invoice",
	paidInvoices: "{count} paid invoices",
	openInvoicesOne: "1 open invoice",
	openInvoices: "{count} open invoices",
	noOpenInvoices: "No open invoices",
	billingPeriod: "Billing period",
	usageHistory: "Daily usage",
	usageCharges: "Estimated usage charges",
	balances: "Balances",
	poweredBy: "Powered by",
	portalLoadingMessage: "Loading the billing portal.",
	portalExpiredMessage:
		"This billing portal link has expired. The merchant can send a new link.",
	portalLoadErrorMessage: "The billing portal could not load.",
	portalRetryLabel: "Try again",
};

export const CUSTOMER_PORTAL_DEFAULTS = {
	title: "Billing",
	description: "Manage your billing.",
	defaultSection: "overview",
	actionsLabel: "Actions",
	methodLabel: "Mobile money",
} as const;

/** How many items the overview previews before linking to the full section. */
export const CUSTOMER_PORTAL_LIMITS = {
	recentInvoices: 3,
	upcomingLines: 3,
	overviewMeters: 2,
} as const;

export type CustomerPortalTone =
	| "success"
	| "warning"
	| "destructive"
	| "neutral"
	| "muted";

export type CustomerPortalStatus = { label: string; tone: CustomerPortalTone };

export const portalSubscriptionStatus: Record<
	CustomerPortalSubscriptionStatus,
	CustomerPortalStatus
> = {
	active: { label: "Active", tone: "success" },
	trialing: { label: "Trial", tone: "warning" },
	past_due: { label: "Past due", tone: "destructive" },
	canceled: { label: "Canceled", tone: "muted" },
};

export const portalInvoiceStatus: Record<
	CustomerPortalInvoiceStatus,
	CustomerPortalStatus
> = {
	paid: { label: "Paid", tone: "success" },
	open: { label: "Open", tone: "neutral" },
	overdue: { label: "Overdue", tone: "destructive" },
	void: { label: "Void", tone: "muted" },
};

export type CustomerPortalNavItem = {
	id: CustomerPortalSection;
	label: string;
};

/** Plans and usage only get a section when there is something to show. */
export function portalNav(
	labels: CustomerPortalLabels,
	available: { plans: boolean; usage: boolean },
): CustomerPortalNavItem[] {
	return [
		{ id: "overview", label: labels.overview },
		...(available.plans ? [{ id: "plans" as const, label: labels.plans }] : []),
		{ id: "payment-methods", label: labels.paymentMethods },
		{ id: "invoices", label: labels.invoices },
		...(available.usage ? [{ id: "usage" as const, label: labels.usage }] : []),
	];
}

/** Falls back to the first section when the requested one is not available. */
export function portalActiveNavItem<Item extends { id: CustomerPortalSection }>(
	nav: readonly Item[],
	section: CustomerPortalSection,
): Item {
	return nav.find((item) => item.id === section) ?? nav[0]!;
}

/** Scrolls the narrow layout's horizontal nav just enough to show `item` clear of the edge fade. */
export function revealPortalNavItem(
	wrap: Pick<HTMLElement, "scrollLeft" | "scrollWidth" | "clientWidth">,
	item: Pick<HTMLElement, "offsetLeft" | "offsetWidth">,
	inset = 40,
): void {
	if (wrap.scrollWidth <= wrap.clientWidth) return;
	const start = item.offsetLeft - inset;
	const end = item.offsetLeft + item.offsetWidth + inset;
	if (start < wrap.scrollLeft) wrap.scrollLeft = Math.max(0, start);
	else if (end > wrap.scrollLeft + wrap.clientWidth)
		wrap.scrollLeft = end - wrap.clientWidth;
}

export function portalPeriodLine<Node>(
	subscription: CustomerPortalSubscription<Node>,
): string | null {
	if (subscription.status === "canceled") return null;
	if (subscription.cancelAtPeriodEnd) {
		return subscription.renewsOn
			? `Cancels on ${subscription.renewsOn}`
			: "Cancels at the end of the billing period";
	}
	if (subscription.status === "trialing" && subscription.trialEndsOn) {
		return `Trial ends on ${subscription.trialEndsOn}`;
	}
	if (subscription.renewsOn) return `Renews on ${subscription.renewsOn}`;
	return null;
}

export function canCancelPortalSubscription<Node>(
	subscription: CustomerPortalSubscription<Node> | undefined,
): boolean {
	return (
		subscription !== undefined &&
		!subscription.cancelAtPeriodEnd &&
		subscription.status !== "canceled"
	);
}

export function canResumePortalSubscription<Node>(
	subscription: CustomerPortalSubscription<Node> | undefined,
): boolean {
	return (
		subscription?.cancelAtPeriodEnd === true &&
		subscription.status !== "canceled"
	);
}

export function portalInterval<Node>(
	subscription: CustomerPortalSubscription<Node> | undefined,
): PricingInterval {
	return subscription?.interval === "year" ? "yearly" : "monthly";
}

/** The billing period suffix for a subscription, such as "/ month" or "/ 3 months". */
export function portalBillingPeriod<Node>(
	subscription: CustomerPortalSubscription<Node>,
	labels: CustomerPortalLabels,
): string {
	const count = subscription.intervalCount ?? 1;
	if (count > 1) {
		const many = {
			day: labels.perDays,
			week: labels.perWeeks,
			month: labels.perMonths,
			year: labels.perYears,
		}[subscription.interval];
		return fill(many, { count: String(count) });
	}
	return {
		day: labels.perDay,
		week: labels.perWeek,
		month: labels.perMonth,
		year: labels.perYear,
	}[subscription.interval];
}

export type PortalPlanPrice<Node> = {
	amount: Node | number | undefined;
	interval: PricingInterval;
};

/** Plans without a yearly price stay on the monthly price. */
export function portalPlanPrice<Node>(
	plan: PricingPlan<Node>,
	interval: PricingInterval,
): PortalPlanPrice<Node> {
	const yearly = interval === "yearly" && plan.price.yearly != null;
	return {
		amount: yearly ? plan.price.yearly : plan.price.monthly,
		interval: yearly ? "yearly" : "monthly",
	};
}

export function portalCurrentPlanId<Node>(
	plans: readonly PricingPlan<Node>[] | undefined,
	subscription: CustomerPortalSubscription<Node> | undefined,
	currentPlanId: string | undefined,
): string | undefined {
	return (
		currentPlanId ??
		plans?.find((plan) => plan.name === subscription?.planName)?.id
	);
}

export function portalPlanFeatures<Node>(
	plans: readonly PricingPlan<Node>[],
): string[] {
	return [...new Set(plans.flatMap((plan) => plan.features))];
}

/** A lone `paymentMethod` is treated as the default unless it says otherwise. */
export function portalPaymentMethods<Node>(
	paymentMethods: CustomerPortalPaymentMethod<Node>[] | undefined,
	paymentMethod: CustomerPortalPaymentMethod<Node> | undefined,
): CustomerPortalPaymentMethod<Node>[] {
	return (
		paymentMethods ??
		(paymentMethod ? [{ isDefault: true, ...paymentMethod }] : [])
	);
}

export function portalPrimaryPaymentMethod<Node>(
	methods: readonly CustomerPortalPaymentMethod<Node>[],
	paymentMethod: CustomerPortalPaymentMethod<Node> | undefined,
): CustomerPortalPaymentMethod<Node> | undefined {
	return (
		paymentMethod ?? methods.find((method) => method.isDefault) ?? methods[0]
	);
}

export function portalMethodLabel<Node>(
	method: CustomerPortalPaymentMethod<Node>,
): string {
	return (
		method.network?.label ??
		method.label ??
		CUSTOMER_PORTAL_DEFAULTS.methodLabel
	);
}

export type CustomerPortalBillingRow = [
	label: string,
	value: string | undefined,
];

export function portalBillingRows(
	details: CustomerPortalBillingDetails | undefined,
	labels: CustomerPortalLabels,
): CustomerPortalBillingRow[] {
	return details
		? [
				[labels.billingName, details.name],
				[labels.billingEmail, details.email],
				[labels.billingPhone, details.phone],
				[labels.billingAddress, details.address],
			]
		: [];
}

export function isPortalInvoiceOutstanding(
	status: CustomerPortalInvoiceStatus,
): boolean {
	return status === "open" || status === "overdue";
}

export function portalOpenInvoiceCount<Node>(
	invoices: readonly CustomerPortalInvoice<Node>[],
	summary: CustomerPortalInvoiceSummary<Node> | undefined,
): number {
	return (
		summary?.openCount ??
		invoices.filter((invoice) => isPortalInvoiceOutstanding(invoice.status))
			.length
	);
}

export function filterPortalInvoices<Node>(
	invoices: readonly CustomerPortalInvoice<Node>[],
	filter: CustomerPortalInvoiceFilter,
): CustomerPortalInvoice<Node>[] {
	return invoices.filter((invoice) =>
		filter === "all"
			? true
			: filter === "paid"
				? invoice.status === "paid"
				: isPortalInvoiceOutstanding(invoice.status),
	);
}

export function portalInvoiceFilters(
	labels: CustomerPortalLabels,
): { id: CustomerPortalInvoiceFilter; label: string }[] {
	return [
		{ id: "all", label: labels.filterAll },
		{ id: "paid", label: labels.filterPaid },
		{ id: "open", label: labels.filterOpen },
	];
}

export function portalCountNote(
	rules: Intl.PluralRules,
	count: number,
	one: string,
	other: string,
): string {
	return fill(plural(rules, count, one, other), { count });
}

export function portalViewInvoiceLabel(
	labels: CustomerPortalLabels,
	number: string,
): string {
	return `${labels.viewInvoice} invoice ${number}`;
}

export function portalPayInvoiceLabel(
	labels: CustomerPortalLabels,
	number: string,
): string {
	return `${labels.payNow}, invoice ${number}`;
}

export function portalSubscribeLabel(
	labels: CustomerPortalLabels,
	planName: string,
): string {
	return `${labels.subscribe} to ${planName}`;
}

export function portalCheckoutPlanLabel(planName: string): string {
	return `${planName} plan`;
}

/** Formats per-currency customer balances as one line per currency without summing across currencies. */
export function portalBalanceLines(
	balances: CustomerPortalBalancesInput | undefined,
	locales?: string,
): CustomerPortalBalanceLine[] {
	if (!balances) return [];
	const entries: CustomerPortalBalance[] = Array.isArray(balances)
		? [...balances]
		: Object.entries(balances).map(([currency, amount]) => ({
				currency,
				amount,
			}));
	return entries.map(({ currency, amount }) => {
		const code = currency.trim().toUpperCase();
		let formatted: string;
		try {
			formatted = formatMoney(
				money(Math.round(amount), parseCurrency(code)),
				locales,
			);
		} catch {
			formatted = `${code} ${amount}`;
		}
		return { currency: code, amount, formatted };
	});
}

export type CustomerPortalNameParts = {
	firstName: string;
	lastName: string;
};

/** Splits a full customer name into first and last names for prefilling embedded checkout. */
export function portalCustomerNameParts(name: string): CustomerPortalNameParts {
	const parts = name.trim().split(/\s+/).filter(Boolean);
	if (parts.length === 0) return { firstName: "", lastName: "" };
	if (parts.length === 1) return { firstName: parts[0]!, lastName: parts[0]! };
	return { firstName: parts[0]!, lastName: parts.slice(1).join(" ") };
}

/** Extracts chargeable saved methods (default first) for Checkout's leading saved-method rows. */
export function portalChargeableSavedMethods<Node>(
	methods: readonly CustomerPortalPaymentMethod<Node>[],
): CheckoutSavedMethod<Node>[] {
	const chargeable = methods.filter(
		(method): method is CustomerPortalPaymentMethod<Node> & { id: string } =>
			method.id !== undefined &&
			method.id.trim().length > 0 &&
			method.chargeable !== false,
	);
	const ordered = [
		...chargeable.filter((method) => method.isDefault),
		...chargeable.filter((method) => !method.isDefault),
	];
	return ordered.map((method) => ({
		id: method.id,
		// SAFETY: portalMethodLabel always returns a plain string, which every supported UI framework renders as a Node.
		label: portalMethodLabel(method) as Node,
		detail: method.detail,
		icon: method.network?.logo,
		currency: method.currency,
	}));
}

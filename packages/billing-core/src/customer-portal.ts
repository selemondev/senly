import { formatMoney, money, parseCurrency } from "@senly/shared";

import type { UsageChartDatum, UsageChartSeries } from "./chart/types";
import type { CheckoutSavedMethod } from "./checkout";
import type { CheckoutClient } from "./checkout-client-store";
import type { PricingInterval, PricingPlan } from "./pricing-table";
import { fill, plural } from "./template";
import type { UsageMeter } from "./usage-meters";
import { validatePhone } from "./validation";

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

export type CustomerPortalInvoiceStatus =
	| "paid"
	| "open"
	| "overdue"
	| "uncollectible"
	| "void";

export type CustomerPortalSection =
	| "overview"
	| "plans"
	| "payment-methods"
	| "invoices"
	| "usage"
	| "access"
	| "agents"
	| "account";

export type CustomerPortalCustomer = {
	name: string;
	email: string;
};

/** Mobile money renewals use invoice checkout, including plans marked `automatic`. */
export type CustomerPortalCollection = "automatic" | "invoice";

export type CustomerPortalPlanChange = {
	priceId: string;
	name: string;
	amount: string;
	kind: "upgrade" | "downgrade" | "switch";
	effectiveOn: string | null;
	appliesAtNextCharge?: boolean;
};

export type CustomerPortalSubscription<Node = string> = {
	planChanges?: CustomerPortalPlanChange[];
	scheduledPlan?: CustomerPortalPlanChange;
	planName: string;
	status: CustomerPortalSubscriptionStatus;
	amount: Node;
	interval: CustomerPortalBillingInterval;
	/** Number of intervals between charges; `3` with `month` bills every 3 months. Defaults to 1. */
	intervalCount?: number;
	renewsOn?: string;
	trialEndsOn?: string;
	cancelAtPeriodEnd?: boolean;
	currency?: string;
	collection?: CustomerPortalCollection;
	/** The method preselected at checkout. A missing ID selects the default method. */
	paymentMethodId?: string | null;
	/** The date of the next renewal invoice. */
	nextChargeOn?: string;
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
	/** The currency's display name, such as "Kenyan Shilling". */
	name: string;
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
	paymentOptions?: string;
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
	keepSubscription?: string;
	cancelDescription?: string;
	removeMethodDescription?: string;
	removeSeatDescription?: string;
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
	upgrade: string;
	downgrade: string;
	switchPlan: string;
	planActionTo?: string;
	planReviewBack?: string;
	closePlanReview?: string;
	confirmUpgrade?: string;
	confirmDowngrade?: string;
	confirmSwitchPlan?: string;
	planChangeNow?: string;
	planChangeLater?: string;
	scheduledPlanNote?: string;
	upgradeNote: string;
	downgradeNote: string;
	switchNote: string;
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
	nextChargePrompt: string;
	nextChargeInvoice: string;
	addNumber: string;
	phoneNumberLabel: string;
	sendPromptLabel: string;
	cancelLabel: string;
	methodAwaitingApproval: string;
	methodAwaitingApprovalNoAmount: string;
	methodNotApproved: string;
	sendAgainLabel: string;
	access: string;
	agents: string;
	account: string;
	licenseKeys: string;
	downloads: string;
	communities: string;
	activations: string;
	activationsOf: string;
	copyKey: string;
	download: string;
	connect: string;
	connectedAs: string;
	agentOrdersWaiting: string;
	agentOrders: string;
	agentOverLimit: string;
	agentApproveBy: string;
	approve: string;
	reject: string;
	rejectReason: string;
	rejectOrder: string;
	agentsNote: string;
	noAgentOrders: string;
	seats: string;
	seatsUsed: string;
	removeSeat: string;
	removeSeatPending: string;
	usageAlerts: string;
	addAlert: string;
	alertAt: string;
	alertEmail: string;
	alertMeter: string;
	alertPercent: string;
	alertPercentInvalid: string;
	saveAlert: string;
	editAlert: string;
	deleteAlert: string;
	noAlerts: string;
	firstName: string;
	lastName: string;
	accountEmailNote: string;
	saveDetails: string;
	discardChanges: string;
	detailsSaved: string;
	nameRequired: string;
	phoneInvalid: string;
	paysWith: string;
	stablecoins: string;
	stablecoinWallet: string;
	defaultMethodNote: string;
};

export const defaultCustomerPortalLabels = {
	overview: "Overview",
	plans: "Subscriptions",
	paymentMethods: "Payment methods",
	paymentOptions: "Pay an invoice",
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
	cancelPlan: "Cancel subscription",
	keepSubscription: "Keep subscription",
	cancelDescription:
		"Access continues until the end of the current billing period. The subscription will not renew.",
	removeMethodDescription:
		"This payment method will no longer appear at checkout.",
	removeSeatDescription:
		"This person will lose access and the seat will become available.",
	resumePlan: "Resume plan",
	updatePaymentMethod: "Edit",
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
	upgrade: "Upgrade",
	downgrade: "Downgrade",
	switchPlan: "Switch plan",
	planActionTo: "{action} to {plan}",
	planReviewBack: "Back",
	closePlanReview: "Close",
	confirmUpgrade: "Confirm upgrade",
	confirmDowngrade: "Confirm downgrade",
	confirmSwitchPlan: "Confirm switch plan",
	planChangeNow: "Starts immediately. Any prorated charge is invoiced now.",
	planChangeLater:
		"Starts on {date}. Your current plan stays active until then.",
	scheduledPlanNote: "{plan} starts on {date} · {amount} {period}",
	upgradeNote:
		"Applies right away. Unused time on your current plan is credited toward the new plan.",
	downgradeNote:
		"Applies right away. Unused time on your current plan is credited to your balance.",
	switchNote:
		"Billing cycle updates right away. Unused time is credited to your next invoice.",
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
	nextCharge: "Next invoice on",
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
	nextChargePrompt:
		"Invoice email on {date} for {amount}. Select Pay at checkout to send the {network} prompt to {phone}.",
	nextChargeInvoice: "Invoice email on {date} for {amount}.",
	addNumber: "Add phone number",
	phoneNumberLabel: "Phone number",
	sendPromptLabel: "Send prompt",
	cancelLabel: "Cancel",
	methodAwaitingApproval:
		"Approve the {amount} prompt on {phone} to save the number",
	methodAwaitingApprovalNoAmount:
		"Approve the prompt on {phone} to save the number",
	methodNotApproved:
		"We could not confirm the payment on {phone}. Check your payment messages before trying again.",
	sendAgainLabel: "Send again",
	access: "Access",
	agents: "Agents",
	account: "Profile",
	licenseKeys: "License keys",
	downloads: "Downloads",
	communities: "Communities",
	activations: "{count} activated",
	activationsOf: "{count} of {limit} activated",
	copyKey: "Copy",
	download: "Download",
	connect: "Connect",
	connectedAs: "Connected as {account}",
	agentOrdersWaiting: "Waiting for approval",
	agentOrders: "Agent orders",
	agentOverLimit: "Over the {limit} limit",
	agentApproveBy: "Approve by {date}",
	approve: "Approve",
	reject: "Reject",
	rejectReason: "Reason",
	rejectOrder: "Reject order",
	agentsNote:
		"Limits are set per currency. An agent with no limit in a currency cannot pay in it.",
	noAgentOrders: "No agent orders yet",
	seats: "Seats",
	seatsUsed: "{used} of {total} used",
	removeSeat: "Remove",
	removeSeatPending: "The seat will be freed. Press Undo to keep it.",
	usageAlerts: "Usage alerts",
	addAlert: "Add alert",
	alertAt: "{meter} reaches {percent}%",
	alertEmail: "Email to {email}",
	alertMeter: "Meter",
	alertPercent: "Percent of limit",
	alertPercentInvalid: "Enter a whole number from 1 to 100",
	saveAlert: "Save alert",
	editAlert: "Edit",
	deleteAlert: "Delete",
	noAlerts: "No usage alerts",
	firstName: "First name",
	lastName: "Last name",
	accountEmailNote: "Invoices and receipts go to this address",
	saveDetails: "Save details",
	discardChanges: "Discard",
	detailsSaved: "Details saved",
	nameRequired: "Enter a first name",
	phoneInvalid: "Enter a valid phone number",
	paysWith: "Pays with",
	stablecoins: "Stablecoins",
	stablecoinWallet: "Invoices are paid from a wallet on {networks}",
	defaultMethodNote: "Preselected at checkout for {currency} payments",
} satisfies CustomerPortalLabels;

export const CUSTOMER_PORTAL_DEFAULTS = {
	title: "Billing",
	description: "",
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
	| "info"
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
	open: { label: "Open", tone: "info" },
	overdue: { label: "Overdue", tone: "destructive" },
	uncollectible: { label: "Uncollectible", tone: "muted" },
	void: { label: "Void", tone: "muted" },
};

export type CustomerPortalNavItem = {
	id: CustomerPortalSection;
	label: string;
};

/** Plans, usage, access and agents only get a section when there is something to show. */
export function portalNav(
	labels: CustomerPortalLabels,
	available: {
		plans: boolean;
		usage: boolean;
		access?: boolean;
		agents?: boolean;
		account?: boolean;
	},
): CustomerPortalNavItem[] {
	const items: CustomerPortalNavItem[] = [
		{ id: "overview", label: labels.overview },
	];
	if (available.plans) items.push({ id: "plans", label: labels.plans });
	items.push(
		{ id: "invoices", label: labels.invoices },
		{ id: "payment-methods", label: labels.paymentMethods },
	);
	if (available.usage) items.push({ id: "usage", label: labels.usage });
	if (available.access) items.push({ id: "access", label: labels.access });
	if (available.agents) items.push({ id: "agents", label: labels.agents });
	if (available.account) items.push({ id: "account", label: labels.account });
	return items;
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

export function portalNextCharge<Node>(
	subscription: CustomerPortalSubscription<Node>,
	paymentMethods: readonly CustomerPortalPaymentMethod<Node>[],
	labels: CustomerPortalLabels,
): string | null {
	const date = subscription.nextChargeOn;
	if (subscription.cancelAtPeriodEnd || !date) return null;
	const scheduled = subscription.scheduledPlan;
	const amount =
		scheduled &&
		(scheduled.appliesAtNextCharge ?? scheduled.effectiveOn === date)
			? scheduled.amount
			: subscription.amount;
	// oxlint-disable-next-line anti-slop/no-runtime-typeof
	if (typeof amount !== "string" || !amount) return null;
	const methodId = subscription.paymentMethodId;
	const method = methodId
		? paymentMethods.find((candidate) => candidate.id === methodId)
		: paymentMethods.find((candidate) => candidate.isDefault);
	if (
		!method?.detail ||
		method.chargeable === false ||
		(subscription.currency && method.currency !== subscription.currency)
	)
		return fill(labels.nextChargeInvoice, { date, amount });
	return fill(labels.nextChargePrompt, {
		date,
		network: portalMethodLabel(method),
		amount,
		phone: method.detail,
	});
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

export type CustomerPortalPlanChangeKind =
	| "subscribe"
	| "upgrade"
	| "downgrade"
	| "switch";

const monthlyRate = (
	amount: number,
	interval: CustomerPortalBillingInterval,
	intervalCount = 1,
): number => {
	const count = Math.max(1, intervalCount);
	switch (interval) {
		case "year":
			return amount / (12 * count);
		case "week":
			return (amount * (52 / 12)) / count;
		case "day":
			return (amount * 30) / count;
		default:
			return amount / count;
	}
};

export type CustomerPortalPlanAction = {
	kind: CustomerPortalPlanChangeKind;
	isCurrent: boolean;
};

const isNumber = <Node>(value: Node | number): value is number =>
	Number.isFinite(value) ||
	Number.isNaN(value) ||
	value === Number.POSITIVE_INFINITY ||
	value === Number.NEGATIVE_INFINITY;

/** Classifies selecting `plan` at `targetInterval` relative to the customer's active subscription. */
export function portalPlanAction<Node>(
	subscription: CustomerPortalSubscription<Node> | undefined,
	currentId: string | undefined,
	plan: PricingPlan<Node>,
	targetInterval: PricingInterval,
): CustomerPortalPlanAction {
	if (!subscription || subscription.status === "canceled") {
		return { kind: "subscribe", isCurrent: false };
	}
	const currentInterval: PricingInterval | null =
		subscription.interval === "year"
			? "yearly"
			: subscription.interval === "month"
				? "monthly"
				: null;
	const samePlan = plan.id === currentId;
	if (
		samePlan &&
		(currentInterval === null || currentInterval === targetInterval)
	) {
		return { kind: "subscribe", isCurrent: true };
	}
	if (samePlan) {
		return { kind: "switch", isCurrent: false };
	}
	const target = portalPlanPrice(plan, targetInterval);
	if (isNumber(subscription.amount) && isNumber(target.amount)) {
		const currentRate = monthlyRate(
			subscription.amount,
			subscription.interval,
			subscription.intervalCount,
		);
		const targetRate = monthlyRate(
			target.amount,
			target.interval === "yearly" ? "year" : "month",
			1,
		);
		if (targetRate > currentRate) {
			return { kind: "upgrade", isCurrent: false };
		}
		if (targetRate < currentRate) {
			return { kind: "downgrade", isCurrent: false };
		}
	}
	return { kind: "switch", isCurrent: false };
}

export function portalPlanActionLabel(
	labels: CustomerPortalLabels,
	kind: CustomerPortalPlanChangeKind,
): string {
	switch (kind) {
		case "upgrade":
			return labels.upgrade;
		case "downgrade":
			return labels.downgrade;
		case "switch":
			return labels.switchPlan;
		default:
			return labels.subscribe;
	}
}

export function portalPlanActionAriaLabel(
	labels: CustomerPortalLabels,
	kind: CustomerPortalPlanChangeKind,
	planName: string,
): string {
	return fill(labels.planActionTo ?? defaultCustomerPortalLabels.planActionTo, {
		action: portalPlanActionLabel(labels, kind),
		plan: planName,
	});
}

export function portalPlanConfirmationLabel(
	labels: CustomerPortalLabels,
	kind: CustomerPortalPlanChange["kind"],
): string {
	switch (kind) {
		case "upgrade":
			return (
				labels.confirmUpgrade ?? defaultCustomerPortalLabels.confirmUpgrade
			);
		case "downgrade":
			return (
				labels.confirmDowngrade ?? defaultCustomerPortalLabels.confirmDowngrade
			);
		case "switch":
			return (
				labels.confirmSwitchPlan ??
				defaultCustomerPortalLabels.confirmSwitchPlan
			);
	}
}

export function planChangeTiming(
	plan: CustomerPortalPlanChange,
	labels: CustomerPortalLabels = defaultCustomerPortalLabels,
) {
	return plan.effectiveOn
		? fill(
				labels.planChangeLater ?? defaultCustomerPortalLabels.planChangeLater,
				{
					date: plan.effectiveOn,
				},
			)
		: (labels.planChangeNow ?? defaultCustomerPortalLabels.planChangeNow);
}

export function portalScheduledPlanNote(
	labels: CustomerPortalLabels,
	plan: CustomerPortalPlanChange,
	period: string,
) {
	return fill(
		labels.scheduledPlanNote ?? defaultCustomerPortalLabels.scheduledPlanNote,
		{
			plan: plan.name,
			date: plan.effectiveOn ?? "",
			amount: plan.amount,
			period,
		},
	);
}

export function portalPlanChangeNote(
	labels: CustomerPortalLabels,
	kind: CustomerPortalPlanChangeKind,
): string | null {
	switch (kind) {
		case "upgrade":
			return labels.upgradeNote;
		case "downgrade":
			return labels.downgradeNote;
		case "switch":
			return labels.switchNote;
		default:
			return null;
	}
}

export function portalDrawerAction<Node>(
	labels: CustomerPortalLabels,
	subscription: CustomerPortalSubscription<Node> | undefined,
	currentId: string | undefined,
	plan: PricingPlan<Node> | undefined,
	interval: PricingInterval | undefined,
) {
	if (!plan || !interval)
		return { title: labels.checkout, label: labels.subscribe, note: null };
	const { kind } = portalPlanAction(subscription, currentId, plan, interval);
	const label = portalPlanActionLabel(labels, kind);
	return {
		title: kind === "subscribe" ? labels.checkout : label,
		label,
		note: portalPlanChangeNote(labels, kind),
	};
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
	const names = new Intl.DisplayNames(locales, { type: "currency" });
	return entries.map(({ currency, amount }) => {
		const code = currency.trim().toUpperCase();
		let formatted: string;
		let name = code;
		try {
			formatted = formatMoney(
				money(Math.round(amount), parseCurrency(code)),
				locales,
			);
			name = names.of(code) ?? code;
		} catch {
			formatted = `${code} ${amount}`;
		}
		return { currency: code, name, amount, formatted };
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

export type CustomerPortalLicenseKey = {
	id: string;
	name: string;
	key: string;
	copyValue?: string;
	activations: number;
	activationLimit?: number;
};

export type CustomerPortalDownload = {
	id: string;
	name: string;
	detail?: string;
	href: string;
};

export type CustomerPortalCommunity = {
	id: string;
	provider: "discord" | "github";
	name: string;
	detail?: string;
	account?: string;
	connectUrl?: string;
};

export type CustomerPortalAccess = {
	licenseKeys?: CustomerPortalLicenseKey[];
	downloads?: CustomerPortalDownload[];
	communities?: CustomerPortalCommunity[];
};

export function hasPortalUsage(
	meters: readonly UsageMeter[] | undefined,
	alerts: readonly CustomerPortalUsageAlert[] | undefined,
	history: CustomerPortalUsageHistory | undefined,
	hasCharges: boolean,
	period: string | undefined,
) {
	return Boolean(
		meters?.length ||
		alerts?.length ||
		history?.data.length ||
		hasCharges ||
		period,
	);
}

export function hasPortalAccess(access: CustomerPortalAccess | undefined) {
	return Boolean(
		access?.licenseKeys?.length ||
		access?.downloads?.length ||
		access?.communities?.length,
	);
}

export function portalActivationsLine(
	key: CustomerPortalLicenseKey,
	labels: CustomerPortalLabels,
): string {
	return key.activationLimit === undefined
		? fill(labels.activations, { count: key.activations })
		: fill(labels.activationsOf, {
				count: key.activations,
				limit: key.activationLimit,
			});
}

export type CustomerPortalAgentOrderStatus =
	| "requires_approval"
	| "approved"
	| "completed"
	| "rejected"
	| "canceled"
	| "expired";

export type CustomerPortalAgentOrder<Node = string> = {
	id: string;
	agentName: string;
	description: string;
	amount: Node;
	status: CustomerPortalAgentOrderStatus;
	date: string;
	limit?: string;
	approveBy?: string;
};

export const portalAgentOrderStatus: Record<
	CustomerPortalAgentOrderStatus,
	CustomerPortalStatus
> = {
	requires_approval: { label: "Needs approval", tone: "warning" },
	approved: { label: "Approved", tone: "neutral" },
	completed: { label: "Paid", tone: "success" },
	rejected: { label: "Rejected", tone: "muted" },
	canceled: { label: "Canceled", tone: "muted" },
	expired: { label: "Expired", tone: "muted" },
};

export function portalAgentOrderGroups<Node>(
	orders: readonly CustomerPortalAgentOrder<Node>[],
) {
	const waiting: CustomerPortalAgentOrder<Node>[] = [];
	const rest: CustomerPortalAgentOrder<Node>[] = [];
	for (const order of orders) {
		(order.status === "requires_approval" ? waiting : rest).push(order);
	}
	return { waiting, rest };
}

export type CustomerPortalSeatHolder = {
	id: string;
	name: string;
	detail?: string;
	removable?: boolean;
};

export type CustomerPortalSeats = {
	total: number;
	holders: CustomerPortalSeatHolder[];
};

export function portalSeatsLine(
	seats: CustomerPortalSeats,
	labels: CustomerPortalLabels,
): string {
	return fill(labels.seatsUsed, {
		used: seats.holders.length,
		total: seats.total,
	});
}

export function portalSeatInitials(name: string): string {
	const trimmed = name.trim();
	const words = trimmed.includes("@")
		? [trimmed.split("@")[0] ?? ""]
		: trimmed.split(/\s+/).filter(Boolean);
	return words
		.slice(0, 2)
		.map((word) => word[0] ?? "")
		.join("")
		.toUpperCase();
}

export type CustomerPortalUsageAlert = {
	id: string;
	meterId: string;
	percent: number;
};

export type CustomerPortalUsageAlertInput = {
	meterId: string;
	percent: number;
};

export function parsePortalAlertPercent(value: string): number | null {
	const trimmed = value.trim();
	if (!/^\d{1,3}$/.test(trimmed)) return null;
	const percent = Number(trimmed);
	return percent >= 1 && percent <= 100 ? percent : null;
}

export type CustomerPortalAccount = {
	firstName: string;
	lastName: string;
	email: string;
	phone?: string;
};

export type CustomerPortalAccountUpdate = {
	firstName: string;
	lastName: string;
	phone: string;
};

export type CustomerPortalAccountErrors = Partial<
	Record<"firstName" | "phone", string>
>;

export function validatePortalAccount(
	update: CustomerPortalAccountUpdate,
	labels: CustomerPortalLabels,
): CustomerPortalAccountErrors {
	const errors: CustomerPortalAccountErrors = {};
	if (!update.firstName.trim()) errors.firstName = labels.nameRequired;
	const phone = update.phone.trim();
	if (phone && validatePhone(phone, labels.phoneInvalid, labels.phoneInvalid)) {
		errors.phone = labels.phoneInvalid;
	}
	return errors;
}

export type CustomerPortalStablecoins = {
	assets: string[];
	networks: string[];
};

export type CustomerPortalStablecoinLines = {
	assets: string;
	networks: string;
	wallet: string;
};

export function portalStablecoinLines(
	stablecoins: CustomerPortalStablecoins,
	labels: CustomerPortalLabels,
	locales?: string,
): CustomerPortalStablecoinLines {
	const or = new Intl.ListFormat(locales, { type: "disjunction" });
	const networks = or.format(stablecoins.networks);
	return {
		assets: or.format(stablecoins.assets),
		networks,
		wallet: fill(labels.stablecoinWallet, { networks }),
	};
}

export type CustomerPortalMethodGroup<Node> = {
	key: string;
	label: string;
	currency?: string;
	methods: CustomerPortalPaymentMethod<Node>[];
};

export function portalMethodGroups<Node>(
	methods: readonly CustomerPortalPaymentMethod<Node>[],
): CustomerPortalMethodGroup<Node>[] {
	const groups = new Map<string, CustomerPortalMethodGroup<Node>>();
	for (const method of methods) {
		const label = portalMethodLabel(method);
		const key = `${label}\u0000${method.currency ?? ""}`;
		let group = groups.get(key);
		if (!group) {
			group = { key, label, methods: [] };
			if (method.currency) group.currency = method.currency;
		}
		if (method.isDefault) group.methods.unshift(method);
		else group.methods.push(method);
		groups.set(key, group);
	}
	return [...groups.values()];
}

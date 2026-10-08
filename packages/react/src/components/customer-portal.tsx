"use client";

import { cn } from "@senly/ui";
import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import { Switch } from "@senly/ui/switch";
import type {
	ComponentPropsWithoutRef,
	KeyboardEvent,
	MouseEvent,
	ReactNode,
} from "react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { AnimatedNumber, type AnimatedNumberFormat } from "./animated-number";
import {
	BackIcon,
	CheckIcon,
	ChevronIcon,
	ChevronRightIcon,
	CloseIcon,
	InvoiceIcon,
	MinusIcon,
	OverviewIcon,
	PhoneIcon,
	PlansIcon,
	PlusIcon,
	UsageIcon,
} from "./customer-portal-icons";
import { HoldToConfirm } from "./hold-to-confirm";
import { useControllable } from "./internal/controllable";
import { fill, plural } from "./internal/template";
import type { PricingInterval, PricingPlan } from "./pricing-table";
import { ScrollFadeList } from "./scroll-fade-list";
import {
	UsageChart,
	type UsageChartDatum,
	type UsageChartSeries,
} from "./usage-chart";
import { type UsageMeter, UsageMeters } from "./usage-meters";

type CustomerPortalSubscriptionStatus =
	| "active"
	| "trialing"
	| "past_due"
	| "canceled";

type CustomerPortalInvoiceStatus = "paid" | "open" | "overdue" | "void";

type CustomerPortalSection =
	| "overview"
	| "plans"
	| "payment-methods"
	| "invoices"
	| "usage";

type CustomerPortalCustomer = {
	name: string;
	email: string;
};

type CustomerPortalSubscription = {
	planName: string;
	status: CustomerPortalSubscriptionStatus;
	amount: ReactNode;
	interval: "month" | "year";
	renewsOn?: string;
	trialEndsOn?: string;
	cancelAtPeriodEnd?: boolean;
};

type CustomerPortalNetwork = {
	label: string;
	/** Brand mark shown in the method tile, e.g. `<MpesaLogo />`. */
	logo?: ReactNode;
};

type CustomerPortalPaymentMethod = {
	id?: string;
	/** Shown when no network is set; defaults to "Mobile money". */
	label?: string;
	/** The mobile money network; its logo and name stand in for the generic phone and label. */
	network?: CustomerPortalNetwork;
	detail?: string;
	isDefault?: boolean;
};

type CustomerPortalInvoice = {
	id: string;
	number: string;
	date: string;
	dueDate?: string;
	amount: ReactNode;
	status: CustomerPortalInvoiceStatus;
};

type CustomerPortalUpcomingInvoice = {
	date: string;
	amount: ReactNode;
	/** At most three are shown. */
	lines?: { label: string; amount: ReactNode }[];
};

type CustomerPortalBillingDetails = {
	name: string;
	email: string;
	phone?: string;
	address?: string;
};

type CustomerPortalInvoiceSummary = {
	paidThisYear: ReactNode;
	/** Invoices behind `paidThisYear`; shown under the total when given. */
	paidCount?: number;
	outstanding?: ReactNode;
	/** Unpaid invoices behind `outstanding`; counted from `invoices` when omitted. */
	openCount?: number;
};

type CustomerPortalUsageHistory = {
	data: UsageChartDatum[];
	series: UsageChartSeries[];
};

type InvoiceFilter = "all" | "paid" | "open";

type CustomerPortalLabels = {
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
	perMonth: string;
	perYear: string;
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
	/** `{count}` is replaced with the number of invoices. */
	paidInvoices: string;
	openInvoicesOne: string;
	/** `{count}` is replaced with the number of invoices. */
	openInvoices: string;
	noOpenInvoices: string;
	billingPeriod: string;
	usageHistory: string;
	usageCharges: string;
	poweredBy: string;
};

const defaultLabels: CustomerPortalLabels = {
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
	perMonth: "/ month",
	perYear: "/ year",
	checkout: "Checkout",
	closeCheckout: "Close checkout",
	subtotal: "Subtotal",
	totalDueToday: "Total due today",
	payWith: "Pay with",
	holdToCancel: "Hold to cancel",
	cancelPending: "Plan will be cancelled. Press Undo to keep it.",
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
	poweredBy: "Powered by",
};

type Tone = "success" | "warning" | "destructive" | "neutral" | "muted";

const subscriptionStatus: Record<
	CustomerPortalSubscriptionStatus,
	{ label: string; tone: Tone }
> = {
	active: { label: "Active", tone: "success" },
	trialing: { label: "Trial", tone: "warning" },
	past_due: { label: "Past due", tone: "destructive" },
	canceled: { label: "Canceled", tone: "muted" },
};

const invoiceStatus: Record<
	CustomerPortalInvoiceStatus,
	{ label: string; tone: Tone }
> = {
	paid: { label: "Paid", tone: "success" },
	open: { label: "Open", tone: "neutral" },
	overdue: { label: "Overdue", tone: "destructive" },
	void: { label: "Void", tone: "muted" },
};

type CustomerPortalProps = Omit<ComponentPropsWithoutRef<"div">, "title"> & {
	customer: CustomerPortalCustomer;
	subscription?: CustomerPortalSubscription;
	/** The method shown on the overview; also the only method when `paymentMethods` is omitted. */
	paymentMethod?: CustomerPortalPaymentMethod;
	paymentMethods?: CustomerPortalPaymentMethod[];
	invoices?: CustomerPortalInvoice[];
	/** Enables the Plans section and its checkout drawer. */
	plans?: PricingPlan[];
	/** Defaults to the plan whose name matches `subscription.planName`. */
	currentPlanId?: string;
	/** Enables the Usage section. */
	usage?: UsageMeter[];
	usagePeriod?: string;
	/** Drawn as a chart under the meters. */
	usageHistory?: CustomerPortalUsageHistory;
	usageCharges?: ReactNode;
	upcomingInvoice?: CustomerPortalUpcomingInvoice;
	/** Shown under the plan rows. */
	plansNote?: ReactNode;
	billingDetails?: CustomerPortalBillingDetails;
	invoiceSummary?: CustomerPortalInvoiceSummary;
	title?: ReactNode;
	description?: ReactNode;
	labels?: Partial<CustomerPortalLabels>;
	section?: CustomerPortalSection;
	defaultSection?: CustomerPortalSection;
	onSectionChange?: (section: CustomerPortalSection) => void;
	/** The plan open in the checkout drawer, or `null` when it is closed. */
	checkoutPlanId?: string | null;
	onCheckoutPlanIdChange?: (planId: string | null) => void;
	onSubscribe?: (planId: string, interval: PricingInterval) => void;
	onChangePlan?: () => void;
	onCancelSubscription?: () => void;
	onResumeSubscription?: () => void;
	onUpdatePaymentMethod?: (id?: string) => void;
	onAddPaymentMethod?: () => void;
	onMakeDefaultPaymentMethod?: (id?: string) => void;
	/** Called after the customer confirms. */
	onRemovePaymentMethod?: (id?: string) => void;
	onEditBillingDetails?: () => void;
	onViewInvoice?: (id: string) => void;
	/** Overdue invoices show a Pay now button when this is set. */
	onPayInvoice?: (id: string) => void;
	/** Number format for numeric amounts, which roll when they change. */
	format?: AnimatedNumberFormat;
	locales?: string;
};

const useIsomorphicLayoutEffect =
	typeof window === "undefined" ? useEffect : useLayoutEffect;

function StatusPill({ tone, children }: { tone: Tone; children: ReactNode }) {
	return (
		<Badge
			variant="outline"
			className={cn(
				"senly-customer-portal__status",
				`senly-customer-portal__status--${tone}`,
			)}
		>
			{children}
		</Badge>
	);
}

function periodLine(subscription: CustomerPortalSubscription): string | null {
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

function planPrice(plan: PricingPlan, interval: PricingInterval) {
	const yearly = interval === "yearly" && plan.price.yearly != null;
	return {
		amount: yearly ? plan.price.yearly : plan.price.monthly,
		interval: yearly ? ("yearly" as const) : ("monthly" as const),
	};
}

const numberFormat = new Intl.NumberFormat();

function InvoiceTable({
	invoices,
	labels,
	full = false,
	onViewInvoice,
	onPayInvoice,
}: {
	invoices: CustomerPortalInvoice[];
	labels: CustomerPortalLabels;
	/** Shows the column headings and caps the height so long histories scroll. */
	full?: boolean;
	onViewInvoice?: (id: string) => void;
	onPayInvoice?: (id: string) => void;
}) {
	if (invoices.length === 0) {
		return <p className="senly-customer-portal__empty">{labels.noInvoices}</p>;
	}
	return (
		<div className="senly-customer-portal__card">
			<ScrollFadeList
				className="senly-customer-portal__invoice-scroll"
				maxHeight={full ? "24rem" : undefined}
			>
				<table
					className="senly-customer-portal__invoices"
					data-full={full ? "" : undefined}
					data-interactive={onViewInvoice ? "" : undefined}
				>
					<colgroup>
						<col />
						<col className="senly-customer-portal__col-status" />
						<col className="senly-customer-portal__col-amount" />
						<col className="senly-customer-portal__col-action" />
					</colgroup>
					<thead
						className={
							full
								? "senly-customer-portal__invoice-head"
								: "senly-customer-portal__sr-only"
						}
					>
						<tr>
							<th scope="col">{labels.invoiceNumber}</th>
							<th scope="col">{labels.invoiceStatusLabel}</th>
							<th scope="col" className="senly-customer-portal__invoice-amount">
								{labels.invoiceAmount}
							</th>
							<th scope="col">
								<span className="senly-customer-portal__sr-only">Actions</span>
							</th>
						</tr>
					</thead>
					<tbody>
						{invoices.map((invoice) => {
							const view = onViewInvoice
								? () => onViewInvoice(invoice.id)
								: undefined;
							return (
								<tr
									key={invoice.id}
									className="senly-customer-portal__invoice"
									onClick={
										view
											? (event: MouseEvent<HTMLTableRowElement>) => {
													// Buttons in the row handle their own clicks.
													if (
														!(event.target instanceof Element) ||
														event.target.closest("button") === null
													) {
														view();
													}
												}
											: undefined
									}
								>
									<td className="senly-customer-portal__invoice-main">
										{view ? (
											<button
												type="button"
												className="senly-customer-portal__invoice-number senly-customer-portal__invoice-open"
												aria-label={`${labels.viewInvoice} invoice ${invoice.number}`}
												onClick={view}
											>
												{invoice.number}
											</button>
										) : (
											<span className="senly-customer-portal__invoice-number">
												{invoice.number}
											</span>
										)}
										<span className="senly-customer-portal__invoice-dates">
											<span>{invoice.date}</span>
											{invoice.dueDate ? (
												<>
													<span aria-hidden="true">{" · "}</span>
													<span>
														{labels.invoiceDue} {invoice.dueDate}
													</span>
												</>
											) : null}
										</span>
									</td>
									<td>
										<StatusPill tone={invoiceStatus[invoice.status].tone}>
											{invoiceStatus[invoice.status].label}
										</StatusPill>
									</td>
									<td className="senly-customer-portal__invoice-amount">
										{invoice.amount}
									</td>
									<td className="senly-customer-portal__invoice-action">
										{invoice.status === "overdue" && onPayInvoice ? (
											<Button
												size="sm"
												aria-label={`${labels.payNow}, invoice ${invoice.number}`}
												onClick={() => onPayInvoice(invoice.id)}
											>
												{labels.payNow}
											</Button>
										) : view ? (
											<ChevronRightIcon />
										) : null}
									</td>
								</tr>
							);
						})}
					</tbody>
				</table>
			</ScrollFadeList>
		</div>
	);
}

/** The network's logo on a tile, or a phone when the method has no network, beside its name. */
function MethodSummary({
	method,
	badge,
}: {
	method: CustomerPortalPaymentMethod;
	badge?: ReactNode;
}) {
	const logo = method.network?.logo;
	return (
		<>
			<span
				className="senly-customer-portal__method-icon"
				data-logo={logo ? "" : undefined}
			>
				{logo ?? <PhoneIcon />}
			</span>
			<span className="senly-customer-portal__method-text">
				<span className="senly-customer-portal__method-label">
					{method.network?.label ?? method.label ?? "Mobile money"}
					{badge}
				</span>
				{method.detail ? (
					<span className="senly-customer-portal__muted">{method.detail}</span>
				) : null}
			</span>
		</>
	);
}

function MethodRow({
	method,
	labels,
	onUpdate,
	onMakeDefault,
	onRemove,
}: {
	method: CustomerPortalPaymentMethod;
	labels: CustomerPortalLabels;
	onUpdate?: (id?: string) => void;
	onMakeDefault?: (id?: string) => void;
	onRemove?: (id?: string) => void;
}) {
	const manage = !method.isDefault && (onMakeDefault || onRemove);
	return (
		<li className="senly-customer-portal__method">
			<MethodSummary
				method={method}
				badge={
					method.isDefault ? (
						<StatusPill tone="neutral">{labels.defaultMethod}</StatusPill>
					) : null
				}
			/>
			<div className="senly-customer-portal__method-actions">
				{manage ? (
					<>
						{onMakeDefault ? (
							<Button
								size="sm"
								variant="secondary"
								onClick={() => onMakeDefault(method.id)}
							>
								{labels.makeDefault}
							</Button>
						) : null}
						{onRemove ? (
							<HoldToConfirm
								className="senly-customer-portal__danger"
								tone="destructive"
								label={labels.removeMethod}
								holdLabel={labels.holdToRemove}
								hint={labels.holdHint}
								undoLabel={labels.undo}
								pendingAnnouncement={labels.removePending}
								onConfirm={() => onRemove(method.id)}
							/>
						) : null}
					</>
				) : (
					<Button
						size="sm"
						variant="secondary"
						onClick={() => onUpdate?.(method.id)}
					>
						{labels.updatePaymentMethod}
					</Button>
				)}
			</div>
		</li>
	);
}

function MiniMeter({ meter }: { meter: UsageMeter }) {
	const ratio =
		meter.limit === undefined
			? null
			: meter.limit <= 0
				? Number(meter.used > 0)
				: meter.used / meter.limit;
	const tone =
		ratio === null
			? "unlimited"
			: ratio >= 1
				? "critical"
				: ratio >= 0.8
					? "warning"
					: "default";
	return (
		<li className="senly-customer-portal__mini" data-tone={tone}>
			<span className="senly-customer-portal__mini-head">
				<span className="senly-customer-portal__mini-name">{meter.name}</span>
				<span className="senly-customer-portal__muted">
					{numberFormat.format(meter.used)}
					{meter.limit === undefined
						? ` ${meter.unit}`
						: ` / ${numberFormat.format(meter.limit)}`}
				</span>
			</span>
			<span className="senly-customer-portal__mini-track" aria-hidden="true">
				<span
					className="senly-customer-portal__mini-fill"
					style={{ transform: `scaleX(${Math.min(ratio ?? 0, 1)})` }}
				/>
			</span>
		</li>
	);
}

function PlanMatrix({
	plans,
	currentId,
	labels,
}: {
	plans: PricingPlan[];
	currentId?: string;
	labels: CustomerPortalLabels;
}) {
	const [open, setOpen] = useState(true);
	const bodyId = useId();
	const features = [...new Set(plans.flatMap((plan) => plan.features))];
	if (features.length === 0) return null;
	return (
		<div
			className="senly-customer-portal__compare"
			data-open={open ? "" : undefined}
		>
			<button
				type="button"
				className="senly-customer-portal__compare-toggle"
				aria-expanded={open}
				aria-controls={bodyId}
				onClick={() => setOpen(!open)}
			>
				{labels.comparePlans}
				<ChevronIcon />
			</button>
			<div
				id={bodyId}
				className="senly-customer-portal__compare-body"
				inert={!open}
			>
				<div className="senly-customer-portal__compare-inner">
					<table className="senly-customer-portal__matrix">
						<thead>
							<tr>
								<th scope="col">
									<span className="senly-customer-portal__sr-only">
										{labels.feature}
									</span>
								</th>
								{plans.map((plan) => (
									<th
										key={plan.id}
										scope="col"
										data-current={plan.id === currentId ? "" : undefined}
									>
										{plan.name}
									</th>
								))}
							</tr>
						</thead>
						<tbody>
							{features.map((feature) => (
								<tr key={feature}>
									<th scope="row">{feature}</th>
									{plans.map((plan) => {
										const has = plan.features.includes(feature);
										return (
											<td key={plan.id} data-included={has ? "" : undefined}>
												{has ? <CheckIcon /> : <MinusIcon />}
												<span className="senly-customer-portal__sr-only">
													{has ? labels.included : labels.notIncluded}
												</span>
											</td>
										);
									})}
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</div>
		</div>
	);
}

function CustomerPortal({
	customer,
	subscription,
	paymentMethod,
	paymentMethods,
	invoices = [],
	plans,
	currentPlanId,
	usage,
	usagePeriod,
	usageHistory,
	usageCharges,
	upcomingInvoice,
	plansNote,
	billingDetails,
	invoiceSummary,
	title = "Billing",
	description = "Manage your billing.",
	labels: labelOverrides,
	section: sectionProp,
	defaultSection = "overview",
	onSectionChange,
	checkoutPlanId: checkoutProp,
	onCheckoutPlanIdChange,
	onSubscribe,
	onChangePlan,
	onCancelSubscription,
	onResumeSubscription,
	onUpdatePaymentMethod,
	onAddPaymentMethod,
	onMakeDefaultPaymentMethod,
	onRemovePaymentMethod,
	onEditBillingDetails,
	onViewInvoice,
	onPayInvoice,
	format,
	locales,
	className,
	onKeyDown,
	...props
}: CustomerPortalProps) {
	const labels = { ...defaultLabels, ...labelOverrides };
	const money = (value: ReactNode) =>
		typeof value === "number" ? (
			<AnimatedNumber value={value} format={format} locales={locales} />
		) : (
			value
		);
	const id = useId();
	const [section, setSection] = useControllable(
		sectionProp,
		defaultSection,
		onSectionChange,
	);
	const [checkoutPlanId, setCheckoutPlanId] = useControllable<string | null>(
		checkoutProp,
		null,
		onCheckoutPlanIdChange,
	);
	const [interval, setInterval] = useState<PricingInterval>(
		subscription?.interval === "year" ? "yearly" : "monthly",
	);
	const [invoiceFilter, setInvoiceFilter] = useState<InvoiceFilter>("all");

	const navRef = useRef<HTMLUListElement>(null);
	const pillRef = useRef<HTMLSpanElement>(null);
	const closeRef = useRef<HTMLButtonElement>(null);
	const returnFocusRef = useRef<HTMLElement | null>(null);
	const lastPlanRef = useRef<PricingPlan | undefined>(undefined);

	const hasPlans = plans !== undefined && plans.length > 0;
	const methods =
		paymentMethods ??
		(paymentMethod ? [{ isDefault: true, ...paymentMethod }] : []);
	const primaryMethod =
		paymentMethod ?? methods.find((method) => method.isDefault) ?? methods[0];
	const currentId =
		currentPlanId ??
		plans?.find((plan) => plan.name === subscription?.planName)?.id;

	const nav: {
		id: CustomerPortalSection;
		label: string;
		icon: ReactNode;
	}[] = [
		{ id: "overview", label: labels.overview, icon: <OverviewIcon /> },
		...(hasPlans
			? [{ id: "plans" as const, label: labels.plans, icon: <PlansIcon /> }]
			: []),
		{
			id: "payment-methods",
			label: labels.paymentMethods,
			icon: <PhoneIcon />,
		},
		{ id: "invoices", label: labels.invoices, icon: <InvoiceIcon /> },
		...(usage
			? [{ id: "usage" as const, label: labels.usage, icon: <UsageIcon /> }]
			: []),
	];
	const active = nav.find((item) => item.id === section) ?? nav[0]!;

	const checkoutPlan = plans?.find((plan) => plan.id === checkoutPlanId);
	if (checkoutPlan) lastPlanRef.current = checkoutPlan;
	const drawerPlan = checkoutPlan ?? lastPlanRef.current;
	const drawerOpen = checkoutPlan !== undefined;

	useIsomorphicLayoutEffect(() => {
		const list = navRef.current;
		const pill = pillRef.current;
		if (!list || !pill) return;
		const place = () => {
			const item = list.querySelector<HTMLElement>("[aria-current='page']");
			if (!item) return;
			pill.style.width = `${item.offsetWidth}px`;
			pill.style.height = `${item.offsetHeight}px`;
			pill.style.transform = `translate(${item.offsetLeft}px, ${item.offsetTop}px)`;
		};
		place();
		pill.dataset.ready = "";
		const observer = new ResizeObserver(place);
		observer.observe(list);
		return () => observer.disconnect();
	}, [active.id, nav.length]);

	useEffect(() => {
		if (drawerOpen) {
			closeRef.current?.focus({ preventScroll: true });
		} else if (returnFocusRef.current) {
			returnFocusRef.current.focus({ preventScroll: true });
			returnFocusRef.current = null;
		}
	}, [drawerOpen]);

	const openCheckout = (planId: string, trigger: HTMLElement) => {
		returnFocusRef.current = trigger;
		setCheckoutPlanId(planId);
	};

	const period = subscription ? periodLine(subscription) : null;
	const canCancel =
		subscription !== undefined &&
		!subscription.cancelAtPeriodEnd &&
		subscription.status !== "canceled";
	const canResume = subscription?.cancelAtPeriodEnd === true;

	const changePlan = () => {
		onChangePlan?.();
		if (hasPlans) setSection("plans");
	};

	const overview = (
		<>
			<section
				className="senly-customer-portal__section"
				aria-labelledby={`${id}-plan`}
			>
				<h4 id={`${id}-plan`} className="senly-customer-portal__label">
					{labels.currentPlan}
				</h4>
				{subscription ? (
					<div className="senly-customer-portal__plan">
						<div className="senly-customer-portal__plan-main">
							<div className="senly-customer-portal__plan-name-row">
								<span className="senly-customer-portal__plan-name">
									{subscription.planName}
								</span>
								<StatusPill tone={subscriptionStatus[subscription.status].tone}>
									{subscriptionStatus[subscription.status].label}
								</StatusPill>
							</div>
							<p className="senly-customer-portal__price">
								<span className="senly-customer-portal__amount">
									{money(subscription.amount)}
								</span>
								<span className="senly-customer-portal__muted">
									{subscription.interval === "year"
										? labels.perYear
										: labels.perMonth}
								</span>
							</p>
							{period ? (
								<p className="senly-customer-portal__muted">{period}</p>
							) : null}
						</div>
						<div className="senly-customer-portal__actions">
							{canResume ? (
								<Button onClick={onResumeSubscription}>
									{labels.resumePlan}
								</Button>
							) : null}
							<Button
								variant={canResume ? "outline" : "default"}
								onClick={changePlan}
							>
								{labels.changePlan}
							</Button>
							{canCancel ? (
								<HoldToConfirm
									className="senly-customer-portal__danger"
									tone="destructive"
									label={labels.cancelPlan}
									holdLabel={labels.holdToCancel}
									hint={labels.holdHint}
									undoLabel={labels.undo}
									pendingAnnouncement={labels.cancelPending}
									onConfirm={() => onCancelSubscription?.()}
								/>
							) : null}
						</div>
					</div>
				) : (
					<div className="senly-customer-portal__plan">
						<div className="senly-customer-portal__plan-main">
							<span className="senly-customer-portal__plan-name">
								{labels.noPlan}
							</span>
							<p className="senly-customer-portal__muted">
								{labels.noPlanDescription}
							</p>
						</div>
						<Button onClick={changePlan}>{labels.choosePlan}</Button>
					</div>
				)}
			</section>

			{upcomingInvoice ? (
				<section
					className="senly-customer-portal__section"
					aria-labelledby={`${id}-upcoming`}
				>
					<h4 id={`${id}-upcoming`} className="senly-customer-portal__label">
						{labels.upcomingInvoice}
					</h4>
					<dl className="senly-customer-portal__lines">
						<div className="senly-customer-portal__line senly-customer-portal__line--total">
							<dt>
								{labels.nextCharge} {upcomingInvoice.date}
							</dt>
							<dd>{money(upcomingInvoice.amount)}</dd>
						</div>
						{upcomingInvoice.lines?.slice(0, 3).map((line) => (
							<div key={line.label} className="senly-customer-portal__line">
								<dt>{line.label}</dt>
								<dd>{money(line.amount)}</dd>
							</div>
						))}
					</dl>
				</section>
			) : null}

			{usage && usage.length > 0 ? (
				<section
					className="senly-customer-portal__section"
					aria-labelledby={`${id}-usage`}
				>
					<div className="senly-customer-portal__section-head">
						<h4 id={`${id}-usage`} className="senly-customer-portal__label">
							{labels.usageThisPeriod}
						</h4>
						<Button
							size="sm"
							variant="secondary"
							onClick={() => setSection("usage")}
						>
							{labels.viewUsage}
						</Button>
					</div>
					<ul className="senly-customer-portal__minis">
						{usage.slice(0, 2).map((meter) => (
							<MiniMeter key={meter.id} meter={meter} />
						))}
					</ul>
				</section>
			) : null}

			<section
				className="senly-customer-portal__section"
				aria-labelledby={`${id}-method`}
			>
				<h4 id={`${id}-method`} className="senly-customer-portal__label">
					{labels.paymentMethod}
				</h4>
				{primaryMethod ? (
					<ul className="senly-customer-portal__methods">
						<MethodRow
							method={{ ...primaryMethod, isDefault: false }}
							labels={labels}
							onUpdate={onUpdatePaymentMethod}
						/>
					</ul>
				) : (
					<div className="senly-customer-portal__plan">
						<p className="senly-customer-portal__muted">
							{labels.noPaymentMethod}
						</p>
						<Button
							size="sm"
							variant="outline"
							onClick={onAddPaymentMethod ?? (() => onUpdatePaymentMethod?.())}
						>
							{labels.addPaymentMethod}
						</Button>
					</div>
				)}
			</section>

			<section
				className="senly-customer-portal__section"
				aria-labelledby={`${id}-invoices`}
			>
				<div className="senly-customer-portal__section-head">
					<h4 id={`${id}-invoices`} className="senly-customer-portal__label">
						{labels.recentInvoices}
					</h4>
					{invoices.length > 3 ? (
						<Button
							size="sm"
							variant="secondary"
							onClick={() => setSection("invoices")}
						>
							{labels.viewAll}
						</Button>
					) : null}
				</div>
				<InvoiceTable
					invoices={invoices.slice(0, 3)}
					labels={labels}
					onViewInvoice={onViewInvoice}
					onPayInvoice={onPayInvoice}
				/>
			</section>
		</>
	);

	const plansView = hasPlans ? (
		<>
			<ul className="senly-customer-portal__plans">
				{plans.map((plan) => {
					const price = planPrice(plan, interval);
					const current = plan.id === currentId;
					return (
						<li
							key={plan.id}
							className="senly-customer-portal__plan-row"
							data-current={current ? "" : undefined}
							data-highlighted={plan.highlighted && !current ? "" : undefined}
						>
							<div className="senly-customer-portal__plan-row-main">
								<div className="senly-customer-portal__plan-row-title">
									<span className="senly-customer-portal__plan-row-name">
										{plan.name}
									</span>
									{current ? (
										<StatusPill tone="success">
											{labels.currentPlanBadge}
										</StatusPill>
									) : plan.badge ? (
										<span className="senly-customer-portal__plan-row-badge">
											{plan.badge}
										</span>
									) : null}
								</div>
								{plan.description ? (
									<span className="senly-customer-portal__plan-row-description">
										{plan.description}
									</span>
								) : null}
							</div>
							<p className="senly-customer-portal__plan-row-price">
								<span className="senly-customer-portal__plan-row-amount">
									{money(price.amount)}
								</span>
								<span className="senly-customer-portal__muted">
									{price.interval === "yearly"
										? labels.perYear
										: labels.perMonth}
								</span>
							</p>
							<div className="senly-customer-portal__plan-row-action">
								{current ? null : (
									<Button
										size="sm"
										variant={plan.highlighted ? "default" : "outline"}
										className="senly-customer-portal__plan-row-button"
										aria-label={`${labels.subscribe} to ${plan.name}`}
										onClick={(event) =>
											openCheckout(plan.id, event.currentTarget)
										}
									>
										{labels.subscribe}
									</Button>
								)}
							</div>
						</li>
					);
				})}
			</ul>
			{plansNote ? (
				<p className="senly-customer-portal__note">{plansNote}</p>
			) : null}
			<PlanMatrix plans={plans} currentId={currentId} labels={labels} />
		</>
	) : null;

	const billingRows: [string, string | undefined][] = billingDetails
		? [
				[labels.billingName, billingDetails.name],
				[labels.billingEmail, billingDetails.email],
				[labels.billingPhone, billingDetails.phone],
				[labels.billingAddress, billingDetails.address],
			]
		: [];

	const openCount =
		invoiceSummary?.openCount ??
		invoices.filter(
			(invoice) => invoice.status === "open" || invoice.status === "overdue",
		).length;
	const hasOutstanding = openCount > 0;
	const pluralRules = new Intl.PluralRules(locales);
	const countNote = (count: number, one: string, other: string) =>
		fill(plural(pluralRules, count, one, other), { count });
	const filteredInvoices = invoices.filter((invoice) =>
		invoiceFilter === "all"
			? true
			: invoiceFilter === "paid"
				? invoice.status === "paid"
				: invoice.status === "open" || invoice.status === "overdue",
	);
	const invoiceFilters: { id: InvoiceFilter; label: string }[] = [
		{ id: "all", label: labels.filterAll },
		{ id: "paid", label: labels.filterPaid },
		{ id: "open", label: labels.filterOpen },
	];

	const methodsView = (
		<>
			<div className="senly-customer-portal__stack">
				{methods.length > 0 ? (
					<ul className="senly-customer-portal__methods">
						{methods.map((method, index) => (
							<MethodRow
								key={method.id ?? index}
								method={method}
								labels={labels}
								onUpdate={onUpdatePaymentMethod}
								onMakeDefault={onMakeDefaultPaymentMethod}
								onRemove={onRemovePaymentMethod}
							/>
						))}
					</ul>
				) : (
					<p className="senly-customer-portal__empty">
						{labels.noPaymentMethod}
					</p>
				)}
			</div>
			{billingDetails ? (
				<section
					className="senly-customer-portal__section"
					aria-labelledby={`${id}-details`}
				>
					<div className="senly-customer-portal__section-head">
						<h4 id={`${id}-details`} className="senly-customer-portal__label">
							{labels.billingDetails}
						</h4>
						{onEditBillingDetails ? (
							<Button
								size="sm"
								variant="secondary"
								onClick={onEditBillingDetails}
							>
								{labels.editBillingDetails}
							</Button>
						) : null}
					</div>
					<dl className="senly-customer-portal__details">
						{billingRows.map(([label, value]) =>
							value ? (
								<div key={label} className="senly-customer-portal__detail">
									<dt>{label}</dt>
									<dd>{value}</dd>
								</div>
							) : null,
						)}
					</dl>
				</section>
			) : null}
		</>
	);

	const views: Record<CustomerPortalSection, ReactNode> = {
		overview,
		plans: plansView,
		"payment-methods": methodsView,
		invoices: (
			<div className="senly-customer-portal__stack">
				{invoiceSummary ? (
					<dl className="senly-customer-portal__totals">
						<div className="senly-customer-portal__total">
							<dt className="senly-customer-portal__label">
								{labels.paidThisYear}
							</dt>
							<dd>{money(invoiceSummary.paidThisYear)}</dd>
							{invoiceSummary.paidCount !== undefined ? (
								<dd className="senly-customer-portal__total-note">
									{countNote(
										invoiceSummary.paidCount,
										labels.paidInvoicesOne,
										labels.paidInvoices,
									)}
								</dd>
							) : null}
						</div>
						{invoiceSummary.outstanding !== undefined ? (
							<div className="senly-customer-portal__total">
								<dt className="senly-customer-portal__label">
									{labels.outstanding}
								</dt>
								<dd data-tone={hasOutstanding ? "destructive" : undefined}>
									{money(invoiceSummary.outstanding)}
								</dd>
								<dd className="senly-customer-portal__total-note">
									{hasOutstanding
										? countNote(
												openCount,
												labels.openInvoicesOne,
												labels.openInvoices,
											)
										: labels.noOpenInvoices}
								</dd>
							</div>
						) : null}
						{upcomingInvoice ? (
							<div className="senly-customer-portal__total">
								<dt className="senly-customer-portal__label">
									{labels.nextInvoice}
								</dt>
								<dd>{money(upcomingInvoice.amount)}</dd>
								<dd className="senly-customer-portal__total-note">
									{upcomingInvoice.date}
								</dd>
							</div>
						) : null}
					</dl>
				) : null}
				<InvoiceTable
					full
					invoices={filteredInvoices}
					labels={labels}
					onViewInvoice={onViewInvoice}
					onPayInvoice={onPayInvoice}
				/>
			</div>
		),
		usage: usage ? (
			<>
				{usagePeriod ? (
					<div className="senly-customer-portal__line senly-customer-portal__line--period">
						<span className="senly-customer-portal__label">
							{labels.billingPeriod}
						</span>
						<span>{usagePeriod}</span>
					</div>
				) : null}
				<UsageMeters
					meters={usage}
					title={labels.usage}
					emptyLabel={labels.noUsage}
					className="senly-customer-portal__usage"
				/>
				{usageHistory ? (
					<UsageChart
						title={labels.usageHistory}
						data={usageHistory.data}
						series={usageHistory.series}
						className="senly-customer-portal__chart"
					/>
				) : null}
				{usageCharges !== undefined ? (
					<div className="senly-customer-portal__line senly-customer-portal__line--charges">
						<span>{labels.usageCharges}</span>
						<span>{money(usageCharges)}</span>
					</div>
				) : null}
			</>
		) : null,
	};

	const drawerPrice = drawerPlan ? planPrice(drawerPlan, interval) : undefined;

	return (
		<div
			data-slot="customer-portal"
			className={cn("senly-customer-portal", className)}
			onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
				onKeyDown?.(event);
				if (event.key === "Escape" && drawerOpen) {
					event.stopPropagation();
					setCheckoutPlanId(null);
				}
			}}
			{...props}
		>
			<div className="senly-customer-portal__frame">
				<aside className="senly-customer-portal__sidebar">
					<div className="senly-customer-portal__brand">
						<h2 className="senly-customer-portal__title">{title}</h2>
						{description ? (
							<p className="senly-customer-portal__description">
								{description}
							</p>
						) : null}
					</div>
					<nav
						aria-label={labels.navigation}
						className="senly-customer-portal__nav-wrap"
					>
						<span
							ref={pillRef}
							aria-hidden="true"
							className="senly-customer-portal__pill"
						/>
						<ul ref={navRef} className="senly-customer-portal__nav">
							{nav.map((item) => (
								<li key={item.id}>
									<button
										type="button"
										className="senly-customer-portal__nav-item"
										aria-current={item.id === active.id ? "page" : undefined}
										onClick={() => setSection(item.id)}
									>
										{item.icon}
										<span>{item.label}</span>
									</button>
								</li>
							))}
						</ul>
					</nav>
					<div className="senly-customer-portal__sidebar-foot">
						<div className="senly-customer-portal__customer">
							<span className="senly-customer-portal__customer-name">
								{customer.name}
							</span>
							<span className="senly-customer-portal__muted">
								{customer.email}
							</span>
						</div>
						<p className="senly-customer-portal__powered">
							{labels.poweredBy} <strong>Senly</strong>
						</p>
					</div>
				</aside>

				<main className="senly-customer-portal__main" inert={drawerOpen}>
					<header className="senly-customer-portal__pane-header">
						{active.id !== "overview" ? (
							<button
								type="button"
								className="senly-customer-portal__back"
								aria-label={labels.back}
								onClick={() => setSection("overview")}
							>
								<BackIcon />
							</button>
						) : null}
						<h3 className="senly-customer-portal__pane-title">
							{active.label}
						</h3>
						{active.id === "plans" &&
						plans?.some((plan) => plan.price.yearly != null) ? (
							<label className="senly-customer-portal__annual">
								<Switch
									checked={interval === "yearly"}
									onCheckedChange={(checked) =>
										setInterval(checked ? "yearly" : "monthly")
									}
								/>
								{labels.billedAnnually}
							</label>
						) : null}
						{active.id === "payment-methods" ? (
							<Button
								size="sm"
								variant="secondary"
								className="senly-customer-portal__add"
								aria-label={labels.addPaymentMethod}
								onClick={
									onAddPaymentMethod ?? (() => onUpdatePaymentMethod?.())
								}
							>
								<PlusIcon />
								<span className="senly-customer-portal__add-label">
									{labels.addPaymentMethod}
								</span>
							</Button>
						) : null}
						{active.id === "invoices" && invoices.length > 0 ? (
							<div
								role="group"
								aria-label={labels.invoiceFilter}
								className="senly-customer-portal__filter"
								data-filter={invoiceFilter}
							>
								<span
									aria-hidden="true"
									className="senly-customer-portal__filter-thumb"
								/>
								{invoiceFilters.map((filter) => (
									<button
										key={filter.id}
										type="button"
										className="senly-customer-portal__filter-item"
										aria-pressed={filter.id === invoiceFilter}
										onClick={() => setInvoiceFilter(filter.id)}
									>
										{filter.label}
									</button>
								))}
							</div>
						) : null}
					</header>
					<ScrollFadeList
						key={active.id}
						className="senly-customer-portal__body"
					>
						<div
							className="senly-customer-portal__panel"
							data-section={active.id}
						>
							{views[active.id]}
						</div>
					</ScrollFadeList>
				</main>
			</div>

			<div
				className="senly-customer-portal__scrim"
				data-open={drawerOpen || undefined}
				aria-hidden="true"
				onClick={() => setCheckoutPlanId(null)}
			/>
			<div
				role="dialog"
				aria-modal="true"
				aria-labelledby={`${id}-checkout`}
				className="senly-customer-portal__drawer"
				data-open={drawerOpen || undefined}
				inert={!drawerOpen}
			>
				<header className="senly-customer-portal__drawer-header">
					<h3
						id={`${id}-checkout`}
						className="senly-customer-portal__pane-title"
					>
						{labels.checkout}
					</h3>
					<button
						ref={closeRef}
						type="button"
						className="senly-customer-portal__back"
						aria-label={labels.closeCheckout}
						onClick={() => setCheckoutPlanId(null)}
					>
						<CloseIcon />
					</button>
				</header>
				{drawerPlan && drawerPrice ? (
					<div className="senly-customer-portal__drawer-body">
						<dl className="senly-customer-portal__summary">
							<div className="senly-customer-portal__summary-row senly-customer-portal__summary-row--plan">
								<dt>{drawerPlan.name} plan</dt>
								<dd>
									<span className="senly-customer-portal__summary-amount">
										{money(drawerPrice.amount)}
									</span>
									<span className="senly-customer-portal__muted">
										{drawerPrice.interval === "yearly"
											? labels.perYear
											: labels.perMonth}
									</span>
								</dd>
							</div>
							<div className="senly-customer-portal__summary-row">
								<dt>{labels.subtotal}</dt>
								<dd>{money(drawerPrice.amount)}</dd>
							</div>
							<div className="senly-customer-portal__summary-row senly-customer-portal__summary-row--total">
								<dt>{labels.totalDueToday}</dt>
								<dd>{money(drawerPrice.amount)}</dd>
							</div>
						</dl>
						{primaryMethod ? (
							<div className="senly-customer-portal__pay-with-group">
								<span className="senly-customer-portal__label">
									{labels.payWith}
								</span>
								<div className="senly-customer-portal__pay-with">
									<MethodSummary method={primaryMethod} />
								</div>
							</div>
						) : null}
						<Button
							className="senly-customer-portal__subscribe"
							onClick={() => onSubscribe?.(drawerPlan.id, drawerPrice.interval)}
						>
							{labels.subscribe}
						</Button>
					</div>
				) : null}
			</div>
		</div>
	);
}

export type {
	CustomerPortalBillingDetails,
	CustomerPortalCustomer,
	CustomerPortalInvoice,
	CustomerPortalInvoiceStatus,
	CustomerPortalInvoiceSummary,
	CustomerPortalLabels,
	CustomerPortalNetwork,
	CustomerPortalPaymentMethod,
	CustomerPortalProps,
	CustomerPortalSection,
	CustomerPortalSubscription,
	CustomerPortalSubscriptionStatus,
	CustomerPortalUpcomingInvoice,
	CustomerPortalUsageHistory,
};
export { CustomerPortal };

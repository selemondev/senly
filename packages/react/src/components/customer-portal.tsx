"use client";
import {
	CHECKOUT_DEFAULTS,
	canCancelPortalSubscription,
	canResumePortalSubscription,
	type CheckoutClient,
	CUSTOMER_PORTAL_DEFAULTS,
	CUSTOMER_PORTAL_LIMITS,
	type CustomerPortalAccess,
	type CustomerPortalAccount,
	type CustomerPortalAccountUpdate,
	type CustomerPortalAgentOrder as CoreCustomerPortalAgentOrder,
	type CustomerPortalBalance,
	type CustomerPortalBalanceLine,
	type CustomerPortalBalancesInput,
	type CustomerPortalBillingDetails,
	type CustomerPortalClient,
	type CustomerPortalClientSnapshot,
	type CustomerPortalCustomer,
	type CustomerPortalData,
	type CustomerPortalUsageHistory,
	type CustomerPortalInvoice as CoreCustomerPortalInvoice,
	type CustomerPortalInvoiceCheckout,
	type CustomerPortalInvoiceFilter,
	type CustomerPortalInvoiceStatus,
	type CustomerPortalInvoiceSummary as CoreCustomerPortalInvoiceSummary,
	type CustomerPortalLabels,
	type CustomerPortalNetwork as CoreCustomerPortalNetwork,
	type CustomerPortalPaymentMethod as CoreCustomerPortalPaymentMethod,
	type CustomerPortalSection,
	type CustomerPortalSubscription as CoreCustomerPortalSubscription,
	type CustomerPortalSubscriptionStatus,
	type CustomerPortalSeats,
	type CustomerPortalStablecoins,
	type CustomerPortalUsageAlert,
	type CustomerPortalUsageAlertInput,
	type CustomerPortalUpcomingInvoice as CoreCustomerPortalUpcomingInvoice,
	defaultCustomerPortalLabels,
	filterPortalInvoices,
	formatNumber,
	hasPortalAccess,
	hasPortalUsage,
	hasYearlyPricing,
	isInvoicePayable,
	meterView,
	portalActiveNavItem,
	portalBalanceLines,
	portalBillingRows,
	portalChargeableSavedMethods,
	portalCheckoutPlanLabel,
	portalCountNote,
	portalCurrentPlanId,
	portalCustomerNameParts,
	portalBillingPeriod,
	portalInterval,
	portalInvoiceFilters,
	portalInvoiceStatus,
	portalMethodGroups,
	portalMethodLabel,
	portalStablecoinLines,
	type StablecoinFamilyClient,
	type StablecoinFundingLinks,
	portalNav,
	portalOpenInvoiceCount,
	portalPayInvoiceLabel,
	portalPaymentMethods,
	fill,
	portalNextCharge,
	type CustomerPortalMethodConfirmation,
	validatePortalPhone,
	portalPeriodLine,
	portalPlanAction,
	portalPlanActionAriaLabel,
	portalPlanActionLabel,
	portalDrawerAction,
	portalPlanFeatures,
	portalPlanPrice,
	portalPrimaryPaymentMethod,
	portalSubscriptionStatus,
	portalViewInvoiceLabel,
	showsPricePeriod,
} from "@senly/billing-core";
import { cn } from "@senly/ui/react";
import { Button } from "@senly/ui/react/button";
import { Sheet, SheetContent, SheetTitle } from "@senly/ui/react/sheet";
import { Switch } from "@senly/ui/react/switch";
import type {
	ComponentPropsWithoutRef,
	KeyboardEvent,
	MouseEvent,
	ReactNode,
} from "react";
import {
	useEffect,
	useId,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";

import { AnimatedNumber, type AnimatedNumberFormat } from "./animated-number";
import { Checkout } from "./checkout";
import {
	AccountIcon,
	AgentIcon,
	BackIcon,
	CheckIcon,
	ChevronIcon,
	ChevronRightIcon,
	CloseIcon,
	InvoiceIcon,
	KeyIcon,
	MenuIcon,
	MinusIcon,
	OverviewIcon,
	PhoneIcon,
	PaymentIcon,
	PencilIcon,
	PlansIcon,
	PlusIcon,
	UsageIcon,
} from "./customer-portal-icons";
import {
	PortalAccessView,
	PortalAccountView,
	PortalAgentsView,
	PortalAlertsSection,
	PortalSeatsSection,
	PortalStablecoinSection,
	StatusPill,
} from "./customer-portal-sections";
import { useControllable } from "./internal/controllable";
import { PortalConfirmation } from "./portal-confirmation";
import { PortalPlanChange } from "./portal-plan-change";
import type { PricingInterval, PricingPlan } from "./pricing-table";
import { ScrollFadeList } from "./scroll-fade-list";
import { UsageChart } from "./usage-chart";
import { type UsageMeter, UsageMeters } from "./usage-meters";

type CustomerPortalSubscription = CoreCustomerPortalSubscription<ReactNode>;
type CustomerPortalNetwork = CoreCustomerPortalNetwork<ReactNode>;
type CustomerPortalPaymentMethod = CoreCustomerPortalPaymentMethod<ReactNode>;
type CustomerPortalInvoice = CoreCustomerPortalInvoice<ReactNode>;
type CustomerPortalUpcomingInvoice =
	CoreCustomerPortalUpcomingInvoice<ReactNode>;
type CustomerPortalInvoiceSummary = CoreCustomerPortalInvoiceSummary<ReactNode>;
type CustomerPortalAgentOrder = CoreCustomerPortalAgentOrder<ReactNode>;

const sectionIcons: Record<CustomerPortalSection, ReactNode> = {
	overview: <OverviewIcon />,
	plans: <PlansIcon />,
	"payment-methods": <PaymentIcon />,
	invoices: <InvoiceIcon />,
	usage: <UsageIcon />,
	access: <KeyIcon />,
	agents: <AgentIcon />,
	account: <AccountIcon />,
};

type CustomerPortalBaseProps = Omit<
	ComponentPropsWithoutRef<"div">,
	"title"
> & {
	subscription?: CustomerPortalSubscription;
	paymentMethod?: CustomerPortalPaymentMethod;
	paymentMethods?: CustomerPortalPaymentMethod[];
	invoices?: CustomerPortalInvoice[];
	plans?: PricingPlan[];
	currentPlanId?: string;
	usage?: UsageMeter[];
	usagePeriod?: string;
	usageHistory?: CustomerPortalUsageHistory;
	usageCharges?: ReactNode;
	upcomingInvoice?: CustomerPortalUpcomingInvoice;
	plansNote?: ReactNode;
	billingDetails?: CustomerPortalBillingDetails;
	invoiceSummary?: CustomerPortalInvoiceSummary;
	/** Per-currency customer credit balances, rendered one line per currency. */
	balances?: CustomerPortalBalancesInput;
	/** Resolves a `CheckoutClient` to pay an open invoice inline inside the portal. */
	invoiceCheckout?: CustomerPortalInvoiceCheckout;
	title?: ReactNode;
	description?: ReactNode;
	labels?: Partial<CustomerPortalLabels>;
	section?: CustomerPortalSection;
	defaultSection?: CustomerPortalSection;
	onSectionChange?: (section: CustomerPortalSection) => void;
	checkoutPlanId?: string | null;
	onCheckoutPlanIdChange?: (planId: string | null) => void;
	onSubscribe?: (planId: string, interval: PricingInterval) => void;
	onChangePlan?: () => void;
	onCancelSubscription?: () => void;
	onResumeSubscription?: () => void;
	onUpdatePaymentMethod?: (id?: string) => void;
	onAddPaymentMethod?: () => void;
	onMakeDefaultPaymentMethod?: (id?: string) => void;
	onRemovePaymentMethod?: (id?: string) => void;
	onEditBillingDetails?: () => void;
	onViewInvoice?: (id: string) => void;
	onPayInvoice?: (id: string) => void;
	access?: CustomerPortalAccess;
	agentOrders?: CustomerPortalAgentOrder[];
	onApproveAgentOrder?: (id: string) => void | Promise<void>;
	onRejectAgentOrder?: (id: string, reason: string) => void | Promise<void>;
	seats?: CustomerPortalSeats;
	onRemoveSeat?: (id: string) => void | Promise<void>;
	usageAlerts?: CustomerPortalUsageAlert[];
	onAddUsageAlert?: (
		input: CustomerPortalUsageAlertInput,
	) => void | Promise<void>;
	onUpdateUsageAlert?: (id: string, percent: number) => void | Promise<void>;
	onDeleteUsageAlert?: (id: string) => void | Promise<void>;
	account?: CustomerPortalAccount;
	onSaveAccount?: (update: CustomerPortalAccountUpdate) => void | Promise<void>;
	stablecoins?: CustomerPortalStablecoins;
	wallets?: readonly StablecoinFamilyClient[];
	checkWalletBalance?: boolean;
	fundingLinks?: StablecoinFundingLinks;
	format?: AnimatedNumberFormat;
	locales?: string;
};

type CustomerPortalProps = CustomerPortalBaseProps &
	(
		| {
				/** Loads the portal session and runs its actions; data props are taken from it. */
				client: CustomerPortalClient;
				customer?: CustomerPortalCustomer;
		  }
		| { client?: undefined; customer: CustomerPortalCustomer }
	);

type CustomerPortalPending = CustomerPortalClientSnapshot["pending"];

type PortalAddMethodFlow = {
	quote?: { label: string; amount: string } | undefined;
	confirmation: CustomerPortalMethodConfirmation | null;
	add: (phone: string) => void;
	dismiss: () => void;
};

type PortalContentProps = CustomerPortalBaseProps & {
	subscriptionId?: string;
	onConfirmPlan?: (priceId: string) => Promise<boolean>;
	customer?: CustomerPortalCustomer;
	notice?: ReactNode;
	pending?: CustomerPortalPending;
	actionError?: string | null;
	addMethodFlow?: PortalAddMethodFlow;
};

function AddMethod({
	flow,
	labels,
	busy,
}: {
	flow: PortalAddMethodFlow;
	labels: CustomerPortalLabels;
	busy: boolean;
}) {
	const id = useId();
	const [open, setOpen] = useState(false);
	const [value, setValue] = useState("");
	const [error, setError] = useState<string | null>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const openRef = useRef<HTMLButtonElement>(null);
	const returnFocus = useRef(false);
	const confirmation = flow.confirmation;
	const awaiting = confirmation?.status === "awaiting_approval";

	useEffect(() => {
		if (awaiting) setOpen(false);
	}, [awaiting]);

	useEffect(() => {
		if (open) inputRef.current?.focus();
		else if (returnFocus.current) {
			returnFocus.current = false;
			openRef.current?.focus();
		}
	}, [open]);

	const reopen = () => {
		setValue("");
		setError(null);
		flow.dismiss();
		setOpen(true);
	};

	if (confirmation?.status === "awaiting_approval") {
		return (
			<p
				role="status"
				className="senly-customer-portal__add-method senly-customer-portal__add-method-status"
			>
				{confirmation.amount === null
					? fill(labels.methodAwaitingApprovalNoAmount, {
							phone: confirmation.phone,
						})
					: fill(labels.methodAwaitingApproval, {
							amount: confirmation.amount,
							phone: confirmation.phone,
						})}
			</p>
		);
	}

	if (confirmation?.status === "not_approved" && !open) {
		return (
			<div className="senly-customer-portal__add-method">
				<p role="status" className="senly-customer-portal__add-method-status">
					{fill(labels.methodNotApproved, { phone: confirmation.phone })}
				</p>
				<div className="senly-customer-portal__method-actions">
					<Button size="sm" onClick={reopen}>
						{labels.sendAgainLabel}
					</Button>
					<Button size="sm" variant="secondary" onClick={flow.dismiss}>
						{labels.cancelLabel}
					</Button>
				</div>
			</div>
		);
	}

	if (!open) {
		return (
			<div className="senly-customer-portal__add-method">
				<Button
					ref={openRef}
					size="sm"
					onClick={() => {
						setValue("");
						setError(null);
						setOpen(true);
					}}
				>
					{labels.addNumber}
				</Button>
			</div>
		);
	}

	const errorId = `${id}-error`;
	return (
		<form
			className="senly-customer-portal__add-method senly-customer-portal__add-method-form"
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				if (busy) return;
				const message = validatePortalPhone(
					value,
					CHECKOUT_DEFAULTS.requiredMessage,
					labels.phoneInvalid,
				);
				setError(message);
				if (message) {
					inputRef.current?.focus();
					return;
				}
				flow.add(value);
			}}
		>
			{flow.quote ? (
				<p className="senly-customer-portal__muted">
					{flow.quote.label} · {flow.quote.amount}
				</p>
			) : null}
			<label className="senly-customer-portal__label">
				{labels.phoneNumberLabel}
				<input
					ref={inputRef}
					className="senly-customer-portal__add-method-input"
					type="tel"
					autoComplete="tel"
					inputMode="tel"
					value={value}
					aria-invalid={error ? true : undefined}
					aria-describedby={error ? errorId : undefined}
					onChange={(event) => setValue(event.target.value)}
				/>
			</label>
			{error ? (
				<p id={errorId} className="senly-customer-portal__add-method-error">
					{error}
				</p>
			) : null}
			<div className="senly-customer-portal__method-actions">
				<Button
					type="submit"
					size="sm"
					disabled={busy}
					aria-busy={busy || undefined}
				>
					{labels.sendPromptLabel}
				</Button>
				<Button
					type="button"
					size="sm"
					variant="secondary"
					onClick={() => {
						returnFocus.current = true;
						setOpen(false);
					}}
				>
					{labels.cancelLabel}
				</Button>
			</div>
		</form>
	);
}

function InvoiceTable({
	invoices,
	labels,
	full = false,
	onViewInvoice,
	onPayInvoice,
	payingId,
}: {
	invoices: CustomerPortalInvoice[];
	labels: CustomerPortalLabels;
	full?: boolean;
	onViewInvoice?: (id: string) => void;
	onPayInvoice?: (id: string) => void;
	payingId?: string;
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
								<span className="senly-customer-portal__sr-only">
									{CUSTOMER_PORTAL_DEFAULTS.actionsLabel}
								</span>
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
									<td className="senly-customer-portal__invoice-cell senly-customer-portal__invoice-main">
										{view ? (
											<button
												type="button"
												className="senly-customer-portal__invoice-number senly-customer-portal__invoice-open"
												aria-label={portalViewInvoiceLabel(
													labels,
													invoice.number,
												)}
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
									<td className="senly-customer-portal__invoice-cell">
										<StatusPill tone={portalInvoiceStatus[invoice.status].tone}>
											{portalInvoiceStatus[invoice.status].label}
										</StatusPill>
									</td>
									<td className="senly-customer-portal__invoice-cell senly-customer-portal__invoice-amount">
										{invoice.amount}
									</td>
									<td className="senly-customer-portal__invoice-cell senly-customer-portal__invoice-action">
										{isInvoicePayable(invoice.status) && onPayInvoice ? (
											<Button
												size="sm"
												aria-label={portalPayInvoiceLabel(
													labels,
													invoice.number,
												)}
												disabled={payingId === invoice.id}
												aria-busy={payingId === invoice.id || undefined}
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
					{portalMethodLabel(method)}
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
	makingDefault = false,
}: {
	method: CustomerPortalPaymentMethod;
	labels: CustomerPortalLabels;
	onUpdate?: (id?: string) => void;
	onMakeDefault?: (id?: string) => void;
	onRemove?: (id?: string) => void;
	makingDefault?: boolean;
}) {
	const manage = !method.isDefault && (onMakeDefault || onRemove);
	const actions = manage || onUpdate;
	return (
		<li className="senly-customer-portal__method">
			<span className="senly-customer-portal__method-text">
				<span className="senly-customer-portal__method-label">
					{method.detail ?? portalMethodLabel(method)}
					{method.isDefault ? (
						<StatusPill tone="neutral">{labels.defaultMethod}</StatusPill>
					) : null}
				</span>
				{method.isDefault && method.currency ? (
					<span className="senly-customer-portal__muted">
						{fill(labels.defaultMethodNote, { currency: method.currency })}
					</span>
				) : null}
			</span>
			{actions ? (
				<div className="senly-customer-portal__method-actions">
					{manage ? (
						<>
							{onMakeDefault ? (
								<Button
									size="sm"
									variant="secondary"
									disabled={makingDefault}
									aria-busy={makingDefault || undefined}
									onClick={() => onMakeDefault(method.id)}
								>
									{labels.makeDefault}
								</Button>
							) : null}
							{onRemove ? (
								<PortalConfirmation
									disabled={makingDefault}
									label={labels.removeMethod}
									target={method.detail ?? portalMethodLabel(method)}
									description={
										labels.removeMethodDescription ??
										defaultCustomerPortalLabels.removeMethodDescription
									}
									dismiss={labels.cancelLabel}
									onConfirm={() => onRemove(method.id)}
								/>
							) : null}
						</>
					) : (
						<Button
							size="sm"
							variant="info"
							aria-label={
								labels.updatePaymentMethod +
								" " +
								(method.detail ?? portalMethodLabel(method))
							}
							onClick={() => onUpdate?.(method.id)}
						>
							<PencilIcon />
							{labels.updatePaymentMethod}
						</Button>
					)}
				</div>
			) : null}
		</li>
	);
}

function MiniMeter({ meter }: { meter: UsageMeter }) {
	const view = meterView(meter, formatNumber);
	return (
		<li className="senly-customer-portal__mini" data-tone={view.tone}>
			<span className="senly-customer-portal__mini-head">
				<span className="senly-customer-portal__mini-name">{meter.name}</span>
				<span className="senly-customer-portal__muted">
					{view.used}
					{view.limit === undefined ? ` ${meter.unit}` : ` / ${view.limit}`}
				</span>
			</span>
			{view.ratio === null ? (
				<span className="senly-customer-portal__muted">{view.status}</span>
			) : (
				<span className="senly-customer-portal__mini-track" aria-hidden="true">
					<span
						className="senly-customer-portal__mini-fill"
						style={{ transform: `scaleX(${Math.min(view.ratio, 1)})` }}
					/>
				</span>
			)}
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
	const features = portalPlanFeatures(plans);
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
								{plans.map((plan) => {
									const current = plan.id === currentId;
									return (
										<th
											key={plan.id}
											scope="col"
											data-current={current ? "" : undefined}
										>
											<span className="senly-customer-portal__matrix-plan">
												{plan.name}
											</span>
											{current ? (
												<span className="senly-customer-portal__matrix-current">
													{labels.currentPlanBadge}
												</span>
											) : null}
										</th>
									);
								})}
							</tr>
						</thead>
						<tbody>
							{features.map((feature) => (
								<tr key={feature}>
									<th scope="row">{feature}</th>
									{plans.map((plan) => {
										const has = plan.features.includes(feature);
										return (
											<td
												key={plan.id}
												data-included={has ? "" : undefined}
												data-current={plan.id === currentId ? "" : undefined}
											>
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

function PortalContent({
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
	balances,
	invoiceCheckout,
	title = CUSTOMER_PORTAL_DEFAULTS.title,
	description = CUSTOMER_PORTAL_DEFAULTS.description,
	labels: labelOverrides,
	section: sectionProp,
	defaultSection = CUSTOMER_PORTAL_DEFAULTS.defaultSection,
	onSectionChange,
	checkoutPlanId: checkoutProp,
	onCheckoutPlanIdChange,
	onSubscribe,
	onConfirmPlan,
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
	access,
	agentOrders,
	onApproveAgentOrder,
	onRejectAgentOrder,
	seats,
	onRemoveSeat,
	usageAlerts,
	onAddUsageAlert,
	onUpdateUsageAlert,
	onDeleteUsageAlert,
	account,
	onSaveAccount,
	stablecoins,
	wallets,
	checkWalletBalance = false,
	fundingLinks,
	format,
	locales,
	className,
	onKeyDown,
	subscriptionId,
	pending = null,
	addMethodFlow,
	actionError = null,
	notice,
	...props
}: PortalContentProps) {
	const labels = { ...defaultCustomerPortalLabels, ...labelOverrides };
	const isNumericValue = (value: ReactNode): value is number =>
		Object(value) !== value &&
		Object.prototype.toString.call(value) === "[object Number]";
	const money = (value: ReactNode) =>
		isNumericValue(value) ? (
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
		portalInterval(subscription),
	);
	const [invoiceFilter, setInvoiceFilter] =
		useState<CustomerPortalInvoiceFilter>("all");

	const [menuOpen, setMenuOpen] = useState(false);
	const menuTrigger = useRef<HTMLButtonElement>(null);
	const paneTitle = useRef<HTMLHeadingElement>(null);
	const followedLink = useRef(false);
	const closeRef = useRef<HTMLButtonElement>(null);
	const returnFocusRef = useRef<HTMLElement | null>(null);
	const lastPlanRef = useRef<PricingPlan | undefined>(undefined);

	const hasPlans = plans !== undefined && plans.length > 0;
	const methods = portalPaymentMethods(paymentMethods, paymentMethod);
	const primaryMethod = portalPrimaryPaymentMethod(methods, paymentMethod);
	const currentId = portalCurrentPlanId(plans, subscription, currentPlanId);

	const identity = customer ? (
		<span className="senly-customer-portal__customer">
			<span
				className="senly-customer-portal__customer-name"
				title={customer.name}
			>
				{customer.name}
			</span>
			<span className="senly-customer-portal__muted" title={customer.email}>
				{customer.email}
			</span>
		</span>
	) : null;
	const nav = portalNav(labels, {
		plans: hasPlans,
		usage: hasPortalUsage(
			usage,
			usageAlerts,
			usageHistory,
			usageCharges != null,
			usagePeriod,
		),
		access: hasPortalAccess(access),
		agents: agentOrders !== undefined && agentOrders.length > 0,
		account: account !== undefined,
	});
	const active = portalActiveNavItem(nav, section);

	const checkoutPlan = plans?.find((plan) => plan.id === checkoutPlanId);
	if (checkoutPlan) lastPlanRef.current = checkoutPlan;
	const drawerPlan = checkoutPlan ?? lastPlanRef.current;
	const [activeInvoiceId, setActiveInvoiceId] = useState<string | null>(null);
	const [invoiceClient, setInvoiceClient] = useState<CheckoutClient | null>(
		null,
	);
	const invoiceClientRef = useRef<CheckoutClient | null>(null);
	const invoiceSeqRef = useRef(0);
	const unmountedRef = useRef(false);
	useEffect(() => {
		unmountedRef.current = false;
		return () => {
			unmountedRef.current = true;
			invoiceSeqRef.current += 1;
			invoiceClientRef.current?.destroy();
			invoiceClientRef.current = null;
		};
	}, []);
	const closeInvoiceCheckout = () => {
		invoiceSeqRef.current += 1;
		invoiceClientRef.current?.destroy();
		invoiceClientRef.current = null;
		setInvoiceClient(null);
		setActiveInvoiceId(null);
	};
	const closeDrawer = () => {
		setCheckoutPlanId(null);
		closeInvoiceCheckout();
	};
	const stablecoinLines = stablecoins
		? portalStablecoinLines(stablecoins, labels, locales)
		: null;
	const mobileMoney = methods.length > 0 || !stablecoinLines;
	const handlePayInvoice = (invoiceId: string) => {
		onPayInvoice?.(invoiceId);
		if (!invoiceCheckout) return;
		setCheckoutPlanId(null);
		const seq = invoiceSeqRef.current + 1;
		invoiceSeqRef.current = seq;
		invoiceClientRef.current?.destroy();
		invoiceClientRef.current = null;
		setInvoiceClient(null);
		setActiveInvoiceId(invoiceId);
		void invoiceCheckout(invoiceId).then(
			(client) => {
				if (unmountedRef.current || invoiceSeqRef.current !== seq) {
					client.destroy();
					return;
				}
				invoiceClientRef.current = client;
				setInvoiceClient(client);
			},
			() => {
				if (unmountedRef.current || invoiceSeqRef.current !== seq) return;
				setActiveInvoiceId(null);
			},
		);
	};
	const payInvoiceAction =
		invoiceCheckout || onPayInvoice ? handlePayInvoice : undefined;
	const activeInvoice = activeInvoiceId
		? invoices.find((invoice) => invoice.id === activeInvoiceId)
		: undefined;
	const chargeableSavedMethods = portalChargeableSavedMethods(methods);
	const customerNameParts = portalCustomerNameParts(customer?.name ?? "");
	const balanceLines = portalBalanceLines(balances, locales);
	const drawerOpen = checkoutPlan !== undefined || activeInvoiceId !== null;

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

	const period = subscription ? portalPeriodLine(subscription) : null;
	const nextCharge = subscription
		? portalNextCharge(subscription, methods, labels)
		: null;
	const canCancel =
		canCancelPortalSubscription(subscription) && onCancelSubscription;
	const canResume =
		canResumePortalSubscription(subscription) && onResumeSubscription;
	const offers =
		!hasPlans &&
		!onChangePlan &&
		onConfirmPlan &&
		subscription?.planChanges?.length
			? subscription.planChanges
			: undefined;
	const canChangePlan = hasPlans || onChangePlan || offers;
	const addMethod =
		onAddPaymentMethod ??
		(onUpdatePaymentMethod ? () => onUpdatePaymentMethod() : undefined);

	const changePlan = () => {
		onChangePlan?.();
		if (hasPlans) setSection("plans");
	};

	const overview = (
		<>
			<section
				className="senly-customer-portal__hero"
				aria-labelledby={`${id}-plan`}
			>
				<h4 id={`${id}-plan`} className="senly-customer-portal__sr-only">
					{labels.currentPlan}
				</h4>
				{subscription ? (
					<div className="senly-customer-portal__hero-main">
						<div className="senly-customer-portal__plan-name-row">
							<span className="senly-customer-portal__plan-name">
								{subscription.planName}
							</span>
							<StatusPill
								tone={portalSubscriptionStatus[subscription.status].tone}
							>
								{portalSubscriptionStatus[subscription.status].label}
							</StatusPill>
						</div>
						<p className="senly-customer-portal__hero-amount">
							<span className="senly-customer-portal__hero-figure">
								{money(subscription.amount)}
							</span>
							<span className="senly-customer-portal__muted">
								{portalBillingPeriod(subscription, labels)}
							</span>
						</p>
						{nextCharge || period ? (
							<p className="senly-customer-portal__hero-note">
								{nextCharge ?? period}
							</p>
						) : null}
					</div>
				) : (
					<div className="senly-customer-portal__hero-main">
						<span className="senly-customer-portal__plan-name">
							{labels.noPlan}
						</span>
						<p className="senly-customer-portal__hero-note">
							{labels.noPlanDescription}
						</p>
					</div>
				)}
				{subscription && (canResume || canChangePlan || canCancel) ? (
					<div className="senly-customer-portal__actions">
						{canResume ? (
							<Button
								size="sm"
								disabled={pending?.action === "resume"}
								aria-busy={pending?.action === "resume" || undefined}
								onClick={canResume}
							>
								{labels.resumePlan}
							</Button>
						) : null}
						{offers && onConfirmPlan ? (
							<PortalPlanChange
								key={subscriptionId}
								current={subscription.planName}
								period={portalBillingPeriod(subscription, labels)}
								options={offers}
								labels={labels}
								pending={!!pending}
								error={actionError}
								onConfirm={onConfirmPlan}
							/>
						) : canChangePlan ? (
							<Button
								size="sm"
								variant={canResume ? "outline" : "default"}
								onClick={changePlan}
							>
								{labels.changePlan}
							</Button>
						) : null}
						{canCancel ? (
							<PortalConfirmation
								key={`cancel-${subscriptionId ?? subscription.planName}`}
								label={labels.cancelPlan}
								target={subscription.planName}
								description={labels.cancelDescription}
								dismiss={labels.keepSubscription}
								disabled={!!pending}
								busy={pending?.action === "cancel"}
								onConfirm={canCancel}
							/>
						) : null}
					</div>
				) : !subscription && canChangePlan ? (
					<div className="senly-customer-portal__actions">
						<Button size="sm" onClick={changePlan}>
							{labels.choosePlan}
						</Button>
					</div>
				) : null}
			</section>

			{subscription?.scheduledPlan && !subscription.cancelAtPeriodEnd && (
				<p role="status" className="senly-customer-portal__note">
					{subscription.scheduledPlan.name} starts on{" "}
					{subscription.scheduledPlan.effectiveOn} ·{" "}
					{subscription.scheduledPlan.amount}{" "}
					{portalBillingPeriod(subscription, labels)}
				</p>
			)}
			<dl className="senly-customer-portal__facts">
				{nextCharge || !mobileMoney ? null : (
					<div className="senly-customer-portal__fact">
						<dt>{labels.paymentMethod}</dt>
						{primaryMethod ? (
							<>
								<dd>{portalMethodLabel(primaryMethod)}</dd>
								{primaryMethod.detail ? (
									<dd className="senly-customer-portal__muted">
										{primaryMethod.detail}
									</dd>
								) : null}
							</>
						) : (
							<dd>
								{addMethod ? (
									<Button size="sm" onClick={addMethod}>
										{labels.addPaymentMethod}
									</Button>
								) : (
									labels.noPaymentMethod
								)}
							</dd>
						)}
					</div>
				)}
				{stablecoinLines && subscription?.collection === "invoice" ? (
					<div className="senly-customer-portal__fact">
						<dt>{labels.paysWith}</dt>
						<dd>{stablecoinLines.assets}</dd>
						<dd className="senly-customer-portal__muted">
							{stablecoinLines.networks}
						</dd>
					</div>
				) : null}
				{balanceLines.length > 0 ? (
					<div className="senly-customer-portal__fact">
						<dt>{labels.balances}</dt>
						{balanceLines.map((line) => (
							<dd key={line.currency}>{line.formatted}</dd>
						))}
					</div>
				) : null}
				{upcomingInvoice ? (
					<div className="senly-customer-portal__fact">
						<dt>{labels.nextInvoice}</dt>
						<dd>{money(upcomingInvoice.amount)}</dd>
						<dd className="senly-customer-portal__muted">
							{upcomingInvoice.date}
						</dd>
					</div>
				) : null}
			</dl>

			{upcomingInvoice?.lines?.length ? (
				<section
					className="senly-customer-portal__section"
					aria-labelledby={`${id}-upcoming`}
				>
					<h4 id={`${id}-upcoming`} className="senly-customer-portal__label">
						{labels.upcomingInvoice}
					</h4>
					<dl className="senly-customer-portal__lines">
						{upcomingInvoice.lines
							.slice(0, CUSTOMER_PORTAL_LIMITS.upcomingLines)
							.map((line) => (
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
						{usage
							.slice(0, CUSTOMER_PORTAL_LIMITS.overviewMeters)
							.map((meter) => (
								<MiniMeter key={meter.id} meter={meter} />
							))}
					</ul>
				</section>
			) : null}

			{seats ? (
				<PortalSeatsSection
					seats={seats}
					labels={labels}
					onRemove={onRemoveSeat}
				/>
			) : null}

			<section
				className="senly-customer-portal__section"
				aria-labelledby={`${id}-invoices`}
			>
				<div className="senly-customer-portal__section-head">
					<h4 id={`${id}-invoices`} className="senly-customer-portal__label">
						{labels.recentInvoices}
					</h4>
					{invoices.length > CUSTOMER_PORTAL_LIMITS.recentInvoices ? (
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
					invoices={invoices.slice(0, CUSTOMER_PORTAL_LIMITS.recentInvoices)}
					labels={labels}
					onViewInvoice={onViewInvoice}
					onPayInvoice={payInvoiceAction}
					payingId={pending?.action === "pay" ? pending.id : undefined}
				/>
			</section>
		</>
	);

	const plansView = hasPlans ? (
		<>
			<ul className="senly-customer-portal__plans">
				{plans.map((plan) => {
					const price = portalPlanPrice(plan, interval);
					const action = portalPlanAction(
						subscription,
						currentId,
						plan,
						price.interval,
					);
					const current = action.isCurrent;
					const actionLabel = portalPlanActionLabel(labels, action.kind);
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
								{showsPricePeriod(price.amount) ? (
									<span className="senly-customer-portal__muted">
										{price.interval === "yearly"
											? labels.perYear
											: labels.perMonth}
									</span>
								) : null}
							</p>
							<div className="senly-customer-portal__plan-row-action">
								{current ? null : (
									<Button
										size="sm"
										variant={
											action.kind === "upgrade" ||
											(action.kind === "subscribe" && plan.highlighted)
												? "default"
												: "outline"
										}
										className="senly-customer-portal__plan-row-button"
										aria-label={portalPlanActionAriaLabel(
											labels,
											action.kind,
											plan.name,
										)}
										onClick={(event) =>
											openCheckout(plan.id, event.currentTarget)
										}
									>
										{actionLabel}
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

	const billingRows = portalBillingRows(billingDetails, labels);

	const openCount = portalOpenInvoiceCount(invoices, invoiceSummary);
	const hasOutstanding = openCount > 0;
	const pluralRules = new Intl.PluralRules(locales);
	const filteredInvoices = filterPortalInvoices(invoices, invoiceFilter);
	const invoiceFilters = portalInvoiceFilters(labels);

	const methodGroups = portalMethodGroups(methods);
	const addMethodControl = addMethodFlow ? (
		<AddMethod
			flow={addMethodFlow}
			labels={labels}
			busy={pending?.action === "add_method"}
		/>
	) : null;
	const payableInvoices =
		payInvoiceAction && active.id === "payment-methods"
			? invoices.filter((invoice) => isInvoicePayable(invoice.status))
			: [];
	const methodsView = (
		<>
			{payableInvoices.length > 0 ? (
				<section
					className="senly-customer-portal__section"
					aria-label={labels.paymentOptions}
				>
					<h4 className="senly-customer-portal__label">
						{labels.paymentOptions}
					</h4>
					<InvoiceTable
						invoices={payableInvoices}
						labels={labels}
						onViewInvoice={onViewInvoice}
						onPayInvoice={payInvoiceAction}
						payingId={pending?.action === "pay" ? pending.id : undefined}
					/>
				</section>
			) : null}
			{methodGroups.map((group) => (
				<section
					key={group.key}
					className="senly-customer-portal__section"
					aria-label={group.label}
				>
					<h4 className="senly-customer-portal__group-title">
						{group.label}
						{group.currency ? (
							<span className="senly-customer-portal__muted">
								{group.currency}
							</span>
						) : null}
					</h4>
					<ul className="senly-customer-portal__methods">
						{group.methods.map((method, index) => (
							<MethodRow
								key={method.id ?? index}
								method={method}
								labels={labels}
								onUpdate={onUpdatePaymentMethod}
								onMakeDefault={onMakeDefaultPaymentMethod}
								onRemove={onRemovePaymentMethod}
								makingDefault={
									pending?.action === "make_default" && pending.id === method.id
								}
							/>
						))}
					</ul>
				</section>
			))}
			{methodGroups.length > 0 ? addMethodControl : null}
			{mobileMoney &&
			methodGroups.length === 0 &&
			(!payableInvoices.length || addMethod || addMethodFlow) ? (
				<div className="senly-customer-portal__stack">
					<p className="senly-customer-portal__empty">
						{labels.noPaymentMethod}
					</p>
					{addMethodFlow ? addMethodControl : null}
				</div>
			) : null}
			{stablecoinLines ? (
				<PortalStablecoinSection lines={stablecoinLines} labels={labels} />
			) : null}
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
								variant="info"
								aria-label={
									labels.editBillingDetails + " " + labels.billingDetails
								}
								onClick={onEditBillingDetails}
							>
								<PencilIcon />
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
									{portalCountNote(
										pluralRules,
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
										? portalCountNote(
												pluralRules,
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
					onPayInvoice={payInvoiceAction}
					payingId={pending?.action === "pay" ? pending.id : undefined}
				/>
			</div>
		),
		usage: (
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
					meters={usage ?? []}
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
				{usageAlerts ? (
					<PortalAlertsSection
						alerts={usageAlerts}
						meters={usage ?? []}
						email={account?.email ?? customer?.email}
						labels={labels}
						onAdd={onAddUsageAlert}
						onUpdate={onUpdateUsageAlert}
						onDelete={onDeleteUsageAlert}
					/>
				) : null}
			</>
		),
		access: access ? (
			<PortalAccessView access={access} labels={labels} />
		) : null,
		agents: agentOrders ? (
			<PortalAgentsView
				orders={agentOrders}
				labels={labels}
				money={money}
				onApprove={onApproveAgentOrder}
				onReject={onRejectAgentOrder}
			/>
		) : null,
		account: account ? (
			<PortalAccountView
				account={account}
				labels={labels}
				onSave={onSaveAccount}
			/>
		) : null,
	};

	const drawerPrice = drawerPlan
		? portalPlanPrice(drawerPlan, interval)
		: undefined;

	const drawerAction = portalDrawerAction(
		labels,
		subscription,
		currentId,
		activeInvoiceId === null ? drawerPlan : undefined,
		drawerPrice?.interval,
	);

	const navigation =
		notice === undefined ? (
			<nav
				aria-label={labels.navigation}
				className="senly-customer-portal__nav-wrap"
			>
				<ul className="senly-customer-portal__nav">
					{nav.map((item) => (
						<li key={item.id}>
							<Button
								variant="ghost"
								className={cn(
									"senly-customer-portal__nav-item",
									item.id === "account" &&
										identity &&
										"senly-customer-portal__profile",
								)}
								aria-label={item.id === "account" ? item.label : undefined}
								aria-current={item.id === active.id ? "page" : undefined}
								onClick={() => {
									if (menuOpen) {
										followedLink.current = true;
										setMenuOpen(false);
									}
									setSection(item.id);
								}}
							>
								{sectionIcons[item.id]}
								<span>{item.label}</span>
								{item.id === "account" && identity ? (
									<>
										{identity}
										<ChevronRightIcon />
									</>
								) : null}
							</Button>
						</li>
					))}
				</ul>
			</nav>
		) : null;

	return (
		<div
			data-slot="customer-portal"
			className={cn("senly-customer-portal", className)}
			onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
				onKeyDown?.(event);
				if (event.key === "Escape" && drawerOpen) {
					event.stopPropagation();
					closeDrawer();
				}
			}}
			{...props}
		>
			<div className="senly-customer-portal__frame">
				<aside className="senly-customer-portal__sidebar">
					{navigation && (
						<>
							<Button
								ref={menuTrigger}
								className="senly-customer-portal__menu"
								variant="ghost"
								size="icon-sm"
								aria-label={labels.navigation}
								aria-haspopup="dialog"
								onClick={() => setMenuOpen(true)}
							>
								<MenuIcon />
							</Button>
							<Sheet open={menuOpen} onOpenChange={setMenuOpen}>
								<SheetContent
									side="left"
									finalFocus={() => {
										const target = followedLink.current
											? paneTitle.current
											: menuTrigger.current;
										followedLink.current = false;
										return target;
									}}
								>
									<SheetTitle>{labels.navigation}</SheetTitle>
									{navigation}
								</SheetContent>
							</Sheet>
						</>
					)}
					<div className="senly-customer-portal__brand">
						<h2 className="senly-customer-portal__title">{title}</h2>
						{description ? (
							<p className="senly-customer-portal__description">
								{description}
							</p>
						) : null}
					</div>
					{navigation}
					<div className="senly-customer-portal__sidebar-foot">
						{!account && identity}
						<p className="senly-customer-portal__powered">
							{labels.poweredBy} <strong>Senly</strong>
						</p>
					</div>
				</aside>

				<div className="senly-customer-portal__main" inert={drawerOpen}>
					{notice !== undefined ? (
						<div className="senly-customer-portal__body">{notice}</div>
					) : (
						<>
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
								<h3
									ref={paneTitle}
									tabIndex={-1}
									className="senly-customer-portal__pane-title"
								>
									{active.label}
								</h3>
								{active.id === "plans" && hasYearlyPricing(plans ?? []) ? (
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
								{active.id === "payment-methods" && addMethod && mobileMoney ? (
									<Button
										size="sm"
										className="senly-customer-portal__add"
										aria-label={labels.addPaymentMethod}
										onClick={addMethod}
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
							{actionError ? (
								<p role="alert" className="senly-customer-portal__action-error">
									{actionError}
								</p>
							) : null}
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
						</>
					)}
				</div>
			</div>

			<div
				className="senly-customer-portal__scrim"
				data-open={drawerOpen || undefined}
				aria-hidden="true"
				onClick={closeDrawer}
			/>
			<div
				role="dialog"
				aria-modal="true"
				aria-labelledby={`${id}-checkout`}
				className={cn(
					"senly-customer-portal__drawer",
					activeInvoiceId !== null && "senly-customer-portal__drawer--checkout",
				)}
				data-open={drawerOpen || undefined}
				inert={!drawerOpen}
			>
				<header className="senly-customer-portal__drawer-header">
					<h3
						id={`${id}-checkout`}
						className="senly-customer-portal__pane-title"
					>
						{drawerAction.title}
					</h3>
					<button
						ref={closeRef}
						type="button"
						className="senly-customer-portal__back"
						aria-label={labels.closeCheckout}
						onClick={closeDrawer}
					>
						<CloseIcon />
					</button>
				</header>
				{activeInvoiceId !== null ? (
					<div className="senly-customer-portal__drawer-checkout">
						{invoiceClient ? (
							<Checkout
								merchant={{
									name:
										// oxlint-disable-next-line anti-slop/no-runtime-typeof
										typeof title === "string"
											? title
											: CUSTOMER_PORTAL_DEFAULTS.title,
								}}
								product={{
									name: activeInvoice ? activeInvoice.number : labels.checkout,
								}}
								price={activeInvoice?.amount ?? ""}
								total={activeInvoice?.amount ?? ""}
								client={invoiceClient}
								savedMethods={chargeableSavedMethods}
								defaultEmail={billingDetails?.email ?? customer?.email}
								defaultFirstName={customerNameParts.firstName}
								defaultLastName={customerNameParts.lastName}
								defaultPhoneNumber={billingDetails?.phone ?? ""}
								locales={locales}
								wallets={wallets}
								checkWalletBalance={checkWalletBalance}
								fundingLinks={fundingLinks}
								onContinue={closeDrawer}
							/>
						) : null}
					</div>
				) : drawerPlan && drawerPrice ? (
					<div className="senly-customer-portal__drawer-body">
						<dl className="senly-customer-portal__summary">
							<div className="senly-customer-portal__summary-row senly-customer-portal__summary-row--plan">
								<dt>{portalCheckoutPlanLabel(drawerPlan.name)}</dt>
								<dd>
									<span className="senly-customer-portal__summary-amount">
										{money(drawerPrice.amount)}
									</span>
									{showsPricePeriod(drawerPrice.amount) ? (
										<span className="senly-customer-portal__muted">
											{drawerPrice.interval === "yearly"
												? labels.perYear
												: labels.perMonth}
										</span>
									) : null}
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
						{drawerAction.note ? (
							<p className="senly-customer-portal__note">{drawerAction.note}</p>
						) : null}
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
							{drawerAction.label}
						</Button>
					</div>
				) : null}
			</div>
		</div>
	);
}

const subscribeNothing = () => () => undefined;
const noSnapshot = (): CustomerPortalClientSnapshot | null => null;
const loadingSnapshot: CustomerPortalClientSnapshot = {
	status: "loading",
	data: null,
	pending: null,
	actionError: null,
	methodConfirmation: null,
};
const serverLoadingSnapshot = () => loadingSnapshot;

function CustomerPortal({ client, customer, ...rest }: CustomerPortalProps) {
	const snapshot = useSyncExternalStore(
		client?.subscribe ?? subscribeNothing,
		client?.getSnapshot ?? noSnapshot,
		client ? serverLoadingSnapshot : noSnapshot,
	);
	const [session, setSession] = useState({ client, key: 0 });
	if (session.client !== client) {
		setSession({ client, key: session.key + 1 });
		return null;
	}
	if (!client)
		return <PortalContent key={session.key} customer={customer} {...rest} />;
	const data = snapshot?.data;
	if (!snapshot || snapshot.status !== "ready" || !data) {
		const labels = { ...defaultCustomerPortalLabels, ...rest.labels };
		const status = snapshot?.status ?? "loading";
		return (
			<PortalContent
				key={session.key}
				{...rest}
				notice={
					<div className="senly-customer-portal__state">
						<p role="status">
							{status === "expired"
								? labels.portalExpiredMessage
								: status === "error"
									? labels.portalLoadErrorMessage
									: labels.portalLoadingMessage}
						</p>
						{status === "error" ? (
							<Button
								variant="outline"
								className="senly-customer-portal__state-retry"
								onClick={() => void client.refresh()}
							>
								{labels.portalRetryLabel}
							</Button>
						) : null}
					</div>
				}
			/>
		);
	}
	return (
		<PortalContent
			key={session.key}
			{...rest}
			{...clientActions(client, data, rest)}
			title={rest.title ?? data.merchantName ?? undefined}
			customer={data.customer}
			subscription={data.subscription}
			subscriptionId={data.subscription?.id}
			paymentMethods={data.paymentMethods}
			invoices={data.invoices}
			balances={data.balances}
			usage={data.usage}
			pending={snapshot.pending}
			actionError={snapshot.actionError}
			addMethodFlow={
				rest.onAddPaymentMethod || data.phoneConfirmation === null
					? undefined
					: {
							quote: data.phoneConfirmation,
							confirmation: snapshot.methodConfirmation,
							add: (phone) => void client.addPaymentMethod(phone),
							dismiss: client.dismissMethodConfirmation,
						}
			}
		/>
	);
}

function clientActions(
	client: CustomerPortalClient,
	data: CustomerPortalData,
	props: CustomerPortalBaseProps,
) {
	const subscription = data.subscription;
	return {
		onConfirmPlan: subscription
			? async (priceId: string) => {
					await client.changePlan(subscription.id, priceId);
					const state = client.getSnapshot();
					return state.status === "ready" && !state.actionError;
				}
			: undefined,
		onCancelSubscription:
			props.onCancelSubscription ??
			(subscription
				? () => void client.cancelSubscription(subscription.id)
				: undefined),
		onResumeSubscription:
			props.onResumeSubscription ??
			(subscription
				? () => void client.resumeSubscription(subscription.id)
				: undefined),
		onMakeDefaultPaymentMethod:
			props.onMakeDefaultPaymentMethod ??
			((id?: string) => {
				if (id) void client.makeDefaultPaymentMethod(id);
			}),
		invoiceCheckout:
			props.invoiceCheckout ??
			(props.onPayInvoice ? undefined : client.invoiceCheckout),
		onViewInvoice:
			props.onViewInvoice ??
			((id: string) => {
				window.open(client.invoicePdfUrl(id), "_blank", "noopener");
			}),
	};
}

export { createCustomerPortalClient } from "@senly/billing-core";
export type {
	CustomerPortalClient,
	CustomerPortalClientSnapshot,
	CustomerPortalData,
};
export type {
	CustomerPortalAccess,
	CustomerPortalAccount,
	CustomerPortalAccountUpdate,
	CustomerPortalAgentOrder,
	CustomerPortalBalance,
	CustomerPortalBalanceLine,
	CustomerPortalBalancesInput,
	CustomerPortalBillingDetails,
	CustomerPortalCustomer,
	CustomerPortalInvoice,
	CustomerPortalBaseProps,
	CustomerPortalInvoiceCheckout,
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
	CustomerPortalSeats,
	CustomerPortalStablecoins,
	CustomerPortalUsageAlert,
	CustomerPortalUsageAlertInput,
	CustomerPortalUsageHistory,
};
export { CustomerPortal };

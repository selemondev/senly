<script lang="ts" module>
	import type {
		AnimatedNumberFormat,
		CheckoutClient,
		CustomerPortalAccess,
		CustomerPortalAccount,
		CustomerPortalAccountUpdate,
		CustomerPortalAction,
		CustomerPortalAgentOrder as CoreCustomerPortalAgentOrder,
		CustomerPortalClient,
		CustomerPortalClientSnapshot,
		CustomerPortalBalancesInput,
		CustomerPortalBillingDetails,
		CustomerPortalCustomer,
		CustomerPortalInvoice as CoreCustomerPortalInvoice,
		CustomerPortalInvoiceCheckout,
		CustomerPortalInvoiceSummary as CoreCustomerPortalInvoiceSummary,
		CustomerPortalLabels,
		CustomerPortalNetwork as CoreCustomerPortalNetwork,
		CustomerPortalPaymentMethod as CoreCustomerPortalPaymentMethod,
		CustomerPortalSeats,
		CustomerPortalSection,
		CustomerPortalStablecoins,
		CustomerPortalSubscription as CoreCustomerPortalSubscription,
		CustomerPortalUpcomingInvoice as CoreCustomerPortalUpcomingInvoice,
		CustomerPortalUsageAlert,
		CustomerPortalUsageAlertInput,
		CustomerPortalUsageHistory,
		PricingInterval,
		PricingPlan as CorePricingPlan,
		StablecoinFamilyClient,
		StablecoinFundingLinks,
		UsageMeter,
	} from "@senly/billing-core";
	import type { HTMLAttributes } from "svelte/elements";

	import type { RenderableNode } from "../../internal/RenderNode.svelte";

	export type {
		CustomerPortalAccess,
		CustomerPortalAccount,
		CustomerPortalAccountUpdate,
		CustomerPortalBalance,
		CustomerPortalBalanceLine,
		CustomerPortalBalancesInput,
		CustomerPortalBillingDetails,
		CustomerPortalCustomer,
		CustomerPortalInvoiceCheckout,
		CustomerPortalInvoiceStatus,
		CustomerPortalLabels,
		CustomerPortalSeats,
		CustomerPortalSection,
		CustomerPortalStablecoins,
		CustomerPortalSubscriptionStatus,
		CustomerPortalUsageAlert,
		CustomerPortalUsageAlertInput,
		CustomerPortalUsageHistory,
	} from "@senly/billing-core";

	export type CustomerPortalSubscription = CoreCustomerPortalSubscription<RenderableNode>;
	export type CustomerPortalNetwork = CoreCustomerPortalNetwork<RenderableNode>;
	export type CustomerPortalPaymentMethod = CoreCustomerPortalPaymentMethod<RenderableNode>;
	export type CustomerPortalInvoice = CoreCustomerPortalInvoice<RenderableNode>;
	export type CustomerPortalUpcomingInvoice = CoreCustomerPortalUpcomingInvoice<RenderableNode>;
	export type CustomerPortalInvoiceSummary = CoreCustomerPortalInvoiceSummary<RenderableNode>;
	export type CustomerPortalAgentOrder = CoreCustomerPortalAgentOrder<RenderableNode>;
	type PricingPlan = CorePricingPlan<RenderableNode>;

	export type CustomerPortalProps = Omit<HTMLAttributes<HTMLDivElement>, "title"> & {
		/** The customer shown in the sidebar. Not needed when `client` provides the data. */
		customer?: CustomerPortalCustomer;
		/** Loads the portal session and runs its actions. With a client, the data props come from `client.getSnapshot().data`. */
		client?: CustomerPortalClient;
		subscription?: CustomerPortalSubscription;
		paymentMethod?: CustomerPortalPaymentMethod;
		paymentMethods?: CustomerPortalPaymentMethod[];
		invoices?: CustomerPortalInvoice[];
		plans?: PricingPlan[];
		currentPlanId?: string;
		usage?: UsageMeter[];
		usagePeriod?: string;
		usageHistory?: CustomerPortalUsageHistory;
		usageCharges?: RenderableNode;
		upcomingInvoice?: CustomerPortalUpcomingInvoice;
		plansNote?: RenderableNode;
		billingDetails?: CustomerPortalBillingDetails;
		invoiceSummary?: CustomerPortalInvoiceSummary;
		/** Per-currency customer credit balances, rendered one line per currency. */
		balances?: CustomerPortalBalancesInput;
		/** Resolves a `CheckoutClient` to pay an open invoice inline inside the portal. */
		invoiceCheckout?: CustomerPortalInvoiceCheckout;
		title?: RenderableNode;
		description?: RenderableNode;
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
		onAddUsageAlert?: (input: CustomerPortalUsageAlertInput) => void | Promise<void>;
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
</script>

<script lang="ts">
	import {
		CHECKOUT_DEFAULTS,
		fill,
		portalNextCharge,
		validatePortalPhone,
		canCancelPortalSubscription,
		canResumePortalSubscription,
		CUSTOMER_PORTAL_DEFAULTS,
		CUSTOMER_PORTAL_LIMITS,
		type CustomerPortalInvoiceFilter,
		type CustomerPortalTone,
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
		portalBillingPeriod,
		portalBillingRows,
		portalChargeableSavedMethods,
		portalCheckoutPlanLabel,
		portalCountNote,
		portalCurrentPlanId,
		portalCustomerNameParts,
		portalInterval,
		portalInvoiceFilters,
		portalInvoiceStatus,
		portalMethodGroups,
		portalMethodLabel,
		portalNav,
		portalOpenInvoiceCount,
		portalPayInvoiceLabel,
		portalPaymentMethods,
		portalPeriodLine,
		portalPlanAction,
		portalPlanActionAriaLabel,
		portalPlanActionLabel,
		portalPlanConfirmationLabel,
		portalScheduledPlanNote,
		planChangeTiming,
		portalDrawerAction,
		portalPlanPrice,
		portalPrimaryPaymentMethod,
		portalStablecoinLines,
		portalSubscriptionStatus,
		portalViewInvoiceLabel,
		showsPricePeriod,
	} from "@senly/billing-core";
	import type { Snippet } from "svelte";
	import { onDestroy, untrack } from "svelte";

	import RenderNode from "../../internal/RenderNode.svelte";
	import { Badge } from "@senly/ui/svelte/badge";
	import { Button } from "@senly/ui/svelte/button";
	import { cn } from "@senly/ui/svelte";
	import { Sheet, SheetContent, SheetTitle } from "@senly/ui/svelte/sheet";
	import { Switch } from "@senly/ui/svelte/switch";
	import Checkout from "../checkout/Checkout.svelte";
	import UsageChart from "../usage/UsageChart.svelte";
	import UsageMeters from "../usage/UsageMeters.svelte";
	import AnimatedNumber from "./AnimatedNumber.svelte";
	import PlanMatrix from "./PlanMatrix.svelte";
	import PortalAccessView from "./PortalAccessView.svelte";
	import PortalAccountView from "./PortalAccountView.svelte";
	import PortalAgentsView from "./PortalAgentsView.svelte";
	import PortalAlertsSection from "./PortalAlertsSection.svelte";
	import PortalConfirmation from "./PortalConfirmation.svelte";
	import PortalIcon, { type PortalIconName } from "./PortalIcon.svelte";
	import PortalSeatsSection from "./PortalSeatsSection.svelte";
	import PortalStablecoinSection from "./PortalStablecoinSection.svelte";
	import ScrollFadeList from "./ScrollFadeList.svelte";

	let {
		customer: customerProp,
		client,
		subscription: subscriptionProp,
		paymentMethod,
		paymentMethods: paymentMethodsProp,
		invoices: invoicesProp = [],
		plans,
		currentPlanId,
		usage: usageProp,
		usagePeriod,
		usageHistory,
		usageCharges,
		upcomingInvoice,
		plansNote,
		billingDetails,
		invoiceSummary,
		balances: balancesProp,
		invoiceCheckout: invoiceCheckoutProp,
		title: titleProp,
		description = CUSTOMER_PORTAL_DEFAULTS.description,
		labels: labelOverrides,
		section = $bindable(),
		defaultSection = CUSTOMER_PORTAL_DEFAULTS.defaultSection,
		onSectionChange,
		checkoutPlanId = $bindable(),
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
		class: className,
		onkeydown,
		...rest
	}: CustomerPortalProps = $props();

	const sectionIcons: Record<CustomerPortalSection, PortalIconName> = {
		overview: "overview",
		plans: "plans",
		"payment-methods": "card",
		invoices: "invoice",
		usage: "usage",
		access: "key",
		agents: "agent",
		account: "account",
	};

	const labels = $derived({ ...defaultCustomerPortalLabels, ...labelOverrides });

	let snapshot = $state.raw<CustomerPortalClientSnapshot | null>(
		untrack(() => client?.getSnapshot() ?? null),
	);
	$effect.pre(() => {
		const current = client;
		if (!current) {
			snapshot = null;
			return;
		}
		snapshot = current.getSnapshot();
		return current.subscribe(() => {
			snapshot = current.getSnapshot();
		});
	});
	const clientData = $derived(snapshot?.data ?? null);
	const pending = $derived(snapshot?.pending ?? null);
	const showsContent = $derived(!client || snapshot?.status === "ready");
	const customer = $derived(clientData ? clientData.customer : customerProp);
	const subscription = $derived<CustomerPortalSubscription | undefined>(
		clientData ? clientData.subscription : subscriptionProp,
	);
	const paymentMethods = $derived<CustomerPortalPaymentMethod[] | undefined>(
		clientData ? clientData.paymentMethods : paymentMethodsProp,
	);
	const invoices = $derived<CustomerPortalInvoice[]>(
		clientData ? clientData.invoices : invoicesProp,
	);
	const balances = $derived(clientData ? clientData.balances : balancesProp);
	const usage = $derived(clientData?.usage ?? usageProp);
	const subscriptionId = $derived(clientData?.subscription?.id);
	const title = $derived<RenderableNode>(
		titleProp ?? clientData?.merchantName ?? CUSTOMER_PORTAL_DEFAULTS.title,
	);
	const methodConfirmation = $derived(snapshot?.methodConfirmation ?? null);
	const addsMethodInline = $derived(client !== undefined && onAddPaymentMethod === undefined && clientData?.phoneConfirmation !== null);
	let addFormGroup = $state<string | null>(null);
	let phoneValue = $state("");
	let phoneError = $state<string | null>(null);
	let phoneInput = $state<HTMLInputElement | null>(null);
	let addNumberButton = $state<HTMLButtonElement | null>(null);
	let focusAddNumber = false;
	const addingMethod = $derived(pending?.action === "add_method");

	$effect(() => {
		if (addFormGroup !== null && phoneInput) phoneInput.focus();
	});
	$effect(() => {
		if (focusAddNumber && addNumberButton) {
			focusAddNumber = false;
			addNumberButton.focus();
		}
	});
	let lastConfirmationStatus: string | null = null;
	$effect.pre(() => {
		const status = methodConfirmation?.status ?? null;
		if (status !== lastConfirmationStatus) {
			lastConfirmationStatus = status;
			if (status !== null) addFormGroup = null;
		}
	});

	function openAddForm(groupKey: string) {
		phoneValue = "";
		phoneError = null;
		addFormGroup = groupKey;
	}

	function closeAddForm() {
		addFormGroup = null;
		phoneError = null;
		focusAddNumber = true;
	}

	function sendAgain(groupKey: string) {
		client?.dismissMethodConfirmation();
		openAddForm(groupKey);
	}

	function submitAddMethod(event: SubmitEvent) {
		event.preventDefault();
		if (!client || addingMethod) return;
		const error = validatePortalPhone(
			phoneValue,
			CHECKOUT_DEFAULTS.requiredMessage,
			labels.phoneInvalid,
		);
		phoneError = error;
		if (error) {
			phoneInput?.focus();
			return;
		}
		void client.addPaymentMethod(phoneValue);
	}

	function isPending(action: CustomerPortalAction, targetId: string | undefined) {
		return pending !== null && pending.action === action && pending.id === targetId;
	}

	const cancelSubscription = $derived.by(() => {
		if (onCancelSubscription) return onCancelSubscription;
		const target = clientData?.subscription;
		if (!client || !target) return undefined;
		return () => void client.cancelSubscription(target.id);
	});
	const resumeSubscription = $derived.by(() => {
		if (onResumeSubscription) return onResumeSubscription;
		const target = clientData?.subscription;
		if (!client || !target) return undefined;
		return () => void client.resumeSubscription(target.id);
	});
	const makeDefaultPaymentMethod = $derived.by(() => {
		if (onMakeDefaultPaymentMethod) return onMakeDefaultPaymentMethod;
		if (!client) return undefined;
		return (methodId?: string) => {
			if (methodId) void client.makeDefaultPaymentMethod(methodId);
		};
	});
	const viewInvoice = $derived.by(() => {
		if (onViewInvoice) return onViewInvoice;
		if (!client) return undefined;
		return (invoiceId: string) => {
			window.open(client.invoicePdfUrl(invoiceId), "_blank", "noopener");
		};
	});

	const invoiceCheckout = $derived.by((): CustomerPortalInvoiceCheckout | undefined => {
		if (invoiceCheckoutProp) return invoiceCheckoutProp;
		if (onPayInvoice || !client) return undefined;
		return (invoiceId) => client.invoiceCheckout(invoiceId);
	});
	const id = $props.id();

	const initialSection = untrack(() => defaultSection);
	const currentSection = $derived(section === undefined ? initialSection : section);
	const currentCheckoutId = $derived(checkoutPlanId === undefined ? null : checkoutPlanId);
	let interval = $state<PricingInterval>(untrack(() => portalInterval(subscription)));
	let invoiceFilter = $state<CustomerPortalInvoiceFilter>("all");

	let menuOpen = $state(false);
	let menuButton = $state<HTMLButtonElement | null>(null);
	let paneTitle = $state<HTMLHeadingElement | null>(null);
	let focusPane = false;
	let closeButton = $state<HTMLButtonElement | null>(null);
	let returnFocus: HTMLElement | null = null;
	let lastPlan = $state<PricingPlan | undefined>();

	function setSection(next: CustomerPortalSection) {
		if (Object.is(next, currentSection)) return;
		section = next;
		onSectionChange?.(next);
	}

	function selectSection(next: CustomerPortalSection) {
		if (menuOpen) {
			focusPane = true;
			menuOpen = false;
		}
		setSection(next);
	}

	function setCheckoutPlanId(next: string | null) {
		if (Object.is(next, currentCheckoutId)) return;
		checkoutPlanId = next;
		onCheckoutPlanIdChange?.(next);
	}

	const hasPlans = $derived(plans !== undefined && plans.length > 0);
	const methods = $derived(portalPaymentMethods(paymentMethods, paymentMethod));
	const primaryMethod = $derived(portalPrimaryPaymentMethod(methods, paymentMethod));
	const currentId = $derived(portalCurrentPlanId(plans, subscription, currentPlanId));

	const nav = $derived(
		portalNav(labels, {
			plans: hasPlans,
			usage: hasPortalUsage(usage, usageAlerts, usageHistory, usageCharges != null, usagePeriod),
			access: hasPortalAccess(access),
			agents: agentOrders !== undefined && agentOrders.length > 0,
			account: account !== undefined,
		}),
	);
	const active = $derived(portalActiveNavItem(nav, currentSection));
	const stablecoinLines = $derived(
		stablecoins ? portalStablecoinLines(stablecoins, labels, locales) : null,
	);
	const mobileMoney = $derived(methods.length > 0 || !stablecoinLines);
	const methodGroups = $derived(portalMethodGroups(methods));

	const checkoutPlan = $derived(plans?.find((plan) => plan.id === currentCheckoutId));
	const drawerPlan = $derived(checkoutPlan ?? lastPlan);
	let activeInvoiceId = $state<string | null>(null);
	let invoiceClient = $state.raw<CheckoutClient | null>(null);
	let invoiceSeq = 0;
	let portalUnmounted = false;

	$effect.pre(() => {
		void client;
		untrack(closeInvoiceCheckout);
		addFormGroup = null;
		phoneValue = "";
		phoneError = null;
		focusAddNumber = false;
	});

	onDestroy(() => {
		portalUnmounted = true;
		closeInvoiceCheckout();
	});

	function closeInvoiceCheckout() {
		invoiceSeq += 1;
		invoiceClient?.destroy();
		invoiceClient = null;
		activeInvoiceId = null;
	}

	function closeDrawer() {
		setCheckoutPlanId(null);
		closeInvoiceCheckout();
	}

	function handlePayInvoice(invoiceId: string) {
		onPayInvoice?.(invoiceId);
		if (!invoiceCheckout) return;
		setCheckoutPlanId(null);
		const seq = ++invoiceSeq;
		invoiceClient?.destroy();
		invoiceClient = null;
		activeInvoiceId = invoiceId;
		void invoiceCheckout(invoiceId).then(
			(client) => {
				if (portalUnmounted || invoiceSeq !== seq) {
					client.destroy();
					return;
				}
				invoiceClient = client;
			},
			() => {
				if (portalUnmounted || invoiceSeq !== seq) return;
				activeInvoiceId = null;
			},
		);
	}

	const payInvoiceAction = $derived(
		invoiceCheckout || onPayInvoice ? handlePayInvoice : undefined,
	);
	const payableInvoices = $derived(
		payInvoiceAction ? invoices.filter((invoice) => isInvoicePayable(invoice.status)) : [],
	);
	const paymentOptions = $derived(labels.paymentOptions ?? defaultCustomerPortalLabels.paymentOptions);
	const activeInvoice = $derived(
		activeInvoiceId ? invoices.find((invoice) => invoice.id === activeInvoiceId) : undefined,
	);
	const chargeableSavedMethods = $derived(portalChargeableSavedMethods(methods));
	const customerNameParts = $derived(portalCustomerNameParts(customer?.name ?? ""));
	const balanceLines = $derived(portalBalanceLines(balances, locales));
	const drawerOpen = $derived(checkoutPlan !== undefined || activeInvoiceId !== null);
	const drawerPrice = $derived(drawerPlan ? portalPlanPrice(drawerPlan, interval) : undefined);
	const drawerAction = $derived(
		portalDrawerAction(
			labels,
			subscription,
			currentId,
			activeInvoiceId === null ? drawerPlan : undefined,
			drawerPrice?.interval,
		),
	);

	$effect.pre(() => {
		if (checkoutPlan) lastPlan = checkoutPlan;
	});

	$effect(() => {
		if (drawerOpen) {
			closeButton?.focus({ preventScroll: true });
		} else if (returnFocus) {
			returnFocus.focus({ preventScroll: true });
			returnFocus = null;
		}
	});

	function openCheckout(planId: string, trigger: HTMLElement) {
		returnFocus = trigger;
		setCheckoutPlanId(planId);
	}

	const period = $derived(subscription ? portalPeriodLine(subscription) : null);
	const nextCharge = $derived(
		subscription ? portalNextCharge(subscription, methods, labels) : null,
	);
	const canCancel = $derived(
		canCancelPortalSubscription(subscription) && cancelSubscription !== undefined,
	);
	const canResume = $derived(
		canResumePortalSubscription(subscription) && resumeSubscription !== undefined,
	);
	const offers = $derived(client && !hasPlans && !onChangePlan ? clientData?.subscription?.planChanges : undefined);
	let reviewing = $state(false);
	let selectedOffer = $state.raw<NonNullable<typeof offers>[number]>();
	let reviewSession = 0;
	$effect.pre(() => {
		void client;
		void subscriptionId;
		reviewSession++;
		reviewing = false;
		selectedOffer = undefined;
	});

	const choice = $derived(offers?.find((offer) => offer === selectedOffer));
	async function confirmChange() {
		const owner = client;
		const session = reviewSession;
		const target = clientData?.subscription;
		if (!owner || !target || !choice || pending) return;
		await owner.changePlan(target.id, choice.priceId);
		if (session === reviewSession && client === owner && subscriptionId === target.id && !owner.getSnapshot().actionError)
			reviewing = false;
	}
	const canChangePlan = $derived(hasPlans || onChangePlan !== undefined);
	const canAddMethod = $derived(
		onAddPaymentMethod !== undefined || onUpdatePaymentMethod !== undefined,
	);

	function changePlan() {
		onChangePlan?.();
		if (hasPlans) setSection("plans");
	}

	function addPaymentMethod() {
		if (onAddPaymentMethod) onAddPaymentMethod();
		else onUpdatePaymentMethod?.();
	}

	const billingRows = $derived(portalBillingRows(billingDetails, labels));
	const openCount = $derived(portalOpenInvoiceCount(invoices, invoiceSummary));
	const hasOutstanding = $derived(openCount > 0);
	const pluralRules = $derived(new Intl.PluralRules(locales));
	const filteredInvoices = $derived(filterPortalInvoices(invoices, invoiceFilter));
	const invoiceFilters = $derived(portalInvoiceFilters(labels));

	function handleKeydown(event: KeyboardEvent & { currentTarget: EventTarget & HTMLDivElement }) {
		onkeydown?.(event);
		if (event.key === "Escape" && drawerOpen) {
			event.stopPropagation();
			closeDrawer();
		}
	}

	function onInvoiceRowClick(event: MouseEvent, view: () => void) {
		if (!(event.target instanceof Element) || event.target.closest("button") === null) view();
	}
</script>

{#snippet money(value: RenderableNode | undefined)}
	{#if typeof value === "number"}
		<AnimatedNumber {value} {format} {locales} />
	{:else}
		<RenderNode node={value} />
	{/if}
{/snippet}

{#snippet statusPill(tone: CustomerPortalTone, text: string)}
	<Badge
		variant="outline"
		class={cn("senly-customer-portal__status", `senly-customer-portal__status--${tone}`)}
	>
		{text}
	</Badge>
{/snippet}

{#snippet invoiceTable(rows: CustomerPortalInvoice[], full: boolean)}
	{#if rows.length === 0}
		<p class="senly-customer-portal__empty">{labels.noInvoices}</p>
	{:else}
		<div class="senly-customer-portal__card">
			<ScrollFadeList
				class="senly-customer-portal__invoice-scroll"
				maxHeight={full ? "24rem" : undefined}
			>
				<table
					class="senly-customer-portal__invoices"
					data-full={full ? "" : undefined}
					data-interactive={viewInvoice ? "" : undefined}
				>
					<colgroup>
						<col />
						<col class="senly-customer-portal__col-status" />
						<col class="senly-customer-portal__col-amount" />
						<col class="senly-customer-portal__col-action" />
					</colgroup>
					<thead
						class={full
							? "senly-customer-portal__invoice-head"
							: "senly-customer-portal__sr-only"}
					>
						<tr>
							<th scope="col">{labels.invoiceNumber}</th>
							<th scope="col">{labels.invoiceStatusLabel}</th>
							<th scope="col" class="senly-customer-portal__invoice-amount">
								{labels.invoiceAmount}
							</th>
							<th scope="col">
								<span class="senly-customer-portal__sr-only">
									{CUSTOMER_PORTAL_DEFAULTS.actionsLabel}
								</span>
							</th>
						</tr>
					</thead>
					<tbody>
						{#each rows as invoice (invoice.id)}
							{const view = $derived(viewInvoice
								? () => viewInvoice(invoice.id)
								: undefined)}
							{const status = $derived(portalInvoiceStatus[invoice.status])}
							<tr
								class="senly-customer-portal__invoice"
								onclick={view ? (event) => onInvoiceRowClick(event, view) : undefined}
							>
								<td class="senly-customer-portal__invoice-cell senly-customer-portal__invoice-main">
									{#if view}
										<button
											type="button"
											class="senly-customer-portal__invoice-number senly-customer-portal__invoice-open"
											aria-label={portalViewInvoiceLabel(labels, invoice.number)}
											onclick={view}
										>
											{invoice.number}
										</button>
									{:else}
										<span class="senly-customer-portal__invoice-number">
											{invoice.number}
										</span>
									{/if}
									<span class="senly-customer-portal__invoice-dates"
										><span>{invoice.date}</span
										>{#if invoice.dueDate}<span aria-hidden="true">{" · "}</span><span
												>{labels.invoiceDue} {invoice.dueDate}</span
											>{/if}</span
									>
								</td>
								<td class="senly-customer-portal__invoice-cell">
									{@render statusPill(status.tone, status.label)}
								</td>
								<td class="senly-customer-portal__invoice-cell senly-customer-portal__invoice-amount">
									<RenderNode node={invoice.amount} />
								</td>
								<td class="senly-customer-portal__invoice-cell senly-customer-portal__invoice-action">
									{#if isInvoicePayable(invoice.status) && payInvoiceAction}
										<Button
											size="sm"
											aria-label={portalPayInvoiceLabel(labels, invoice.number)}
											disabled={isPending("pay", invoice.id)}
											aria-busy={isPending("pay", invoice.id) || undefined}
											onclick={() => payInvoiceAction(invoice.id)}
										>
											{labels.payNow}
										</Button>
									{:else if view}
										<PortalIcon name="chevron-right" />
									{/if}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</ScrollFadeList>
		</div>
	{/if}
{/snippet}

{#snippet methodSummary(method: CustomerPortalPaymentMethod, badge?: Snippet)}
	{const logo = $derived(method.network?.logo)}
	<span class="senly-customer-portal__method-icon" data-logo={logo ? "" : undefined}>
		{#if logo}
			<RenderNode node={logo} />
		{:else}
			<PortalIcon name="phone" />
		{/if}
	</span>
	<span class="senly-customer-portal__method-text">
		<span class="senly-customer-portal__method-label">
			{portalMethodLabel(method)}
			{@render badge?.()}
		</span>
		{#if method.detail}
			<span class="senly-customer-portal__muted">{method.detail}</span>
		{/if}
	</span>
{/snippet}

{#snippet defaultBadge()}
	{@render statusPill("neutral", labels.defaultMethod)}
{/snippet}

{#snippet methodRow(method: CustomerPortalPaymentMethod, manageable: boolean)}
	{const onMakeDefault = $derived(manageable ? makeDefaultPaymentMethod : undefined)}
	{const onRemove = $derived(manageable ? onRemovePaymentMethod : undefined)}
	{const manage = $derived(!method.isDefault && (onMakeDefault || onRemove))}
	<li class="senly-customer-portal__method">
		<span class="senly-customer-portal__method-text">
			<span class="senly-customer-portal__method-label">
				{method.detail ?? portalMethodLabel(method)}
				{#if method.isDefault}
					{@render defaultBadge()}
				{/if}
			</span>
			{#if method.isDefault && method.currency}
				<span class="senly-customer-portal__muted">
					{fill(labels.defaultMethodNote, { currency: method.currency })}
				</span>
			{/if}
		</span>
		{#if manage || onUpdatePaymentMethod}
			<div class="senly-customer-portal__method-actions">
				{#if manage}
					{#if onMakeDefault}
						<Button
							size="sm"
							variant="secondary"
							disabled={isPending("make_default", method.id)}
							aria-busy={isPending("make_default", method.id) || undefined}
							onclick={() => onMakeDefault(method.id)}
						>
							{labels.makeDefault}
						</Button>
					{/if}
					{#if onRemove}
						<PortalConfirmation
							disabled={isPending("make_default", method.id)}
							label={labels.removeMethod}
							target={method.detail ?? portalMethodLabel(method)}
							description={labels.removeMethodDescription ?? defaultCustomerPortalLabels.removeMethodDescription}
							dismiss={labels.cancelLabel}
							onConfirm={() => onRemove(method.id)}
						/>
					{/if}
				{:else}
					<Button
						size="sm"
						variant="info"
						aria-label={labels.updatePaymentMethod + " " + (method.detail ?? portalMethodLabel(method))}
						onclick={() => onUpdatePaymentMethod?.(method.id)}
					>
						<PortalIcon name="pencil" />
						{labels.updatePaymentMethod}
					</Button>
				{/if}
			</div>
		{/if}
	</li>
{/snippet}

{#snippet miniMeter(meter: UsageMeter)}
	{const view = $derived(meterView(meter, formatNumber))}
	<li class="senly-customer-portal__mini" data-tone={view.tone}>
		<span class="senly-customer-portal__mini-head">
			<span class="senly-customer-portal__mini-name">{meter.name}</span>
			<span class="senly-customer-portal__muted"
				>{view.used}{view.limit === undefined ? ` ${meter.unit}` : ` / ${view.limit}`}</span
			>
		</span>
		{#if view.ratio === null}
			<span class="senly-customer-portal__muted">{view.status}</span>
		{:else}
			<span class="senly-customer-portal__mini-track" aria-hidden="true">
				<span
					class="senly-customer-portal__mini-fill"
					style:transform={`scaleX(${Math.min(view.ratio, 1)})`}
				></span>
			</span>
		{/if}
	</li>
{/snippet}

{#snippet overview()}
	<section class="senly-customer-portal__hero" aria-labelledby={`${id}-plan`}>
		<h4 id={`${id}-plan`} class="senly-customer-portal__sr-only">{labels.currentPlan}</h4>
		{#if subscription}
			{const status = $derived(portalSubscriptionStatus[subscription.status])}
			<div class="senly-customer-portal__hero-main">
				<div class="senly-customer-portal__plan-name-row">
					<span class="senly-customer-portal__plan-name">{subscription.planName}</span>
					{@render statusPill(status.tone, status.label)}
				</div>
				<p class="senly-customer-portal__hero-amount">
					<span class="senly-customer-portal__hero-figure">
						{@render money(subscription.amount)}
					</span>
					<span class="senly-customer-portal__muted">
						{portalBillingPeriod(subscription, labels)}
					</span>
				</p>
				{#if nextCharge || period}
					<p class="senly-customer-portal__hero-note">{nextCharge ?? period}</p>
				{/if}
			</div>
		{:else}
			<div class="senly-customer-portal__hero-main">
				<span class="senly-customer-portal__plan-name">{labels.noPlan}</span>
				<p class="senly-customer-portal__hero-note">{labels.noPlanDescription}</p>
			</div>
		{/if}
		{#if subscription && (canResume || canChangePlan || offers?.length || canCancel)}
			<div class="senly-customer-portal__actions">
				{#if canResume}
					<Button
						size="sm"
						disabled={isPending("resume", subscriptionId)}
						aria-busy={isPending("resume", subscriptionId) || undefined}
						onclick={() => resumeSubscription?.()}>{labels.resumePlan}</Button
					>
				{/if}
				{#if offers?.length}
					<Button size="sm" aria-expanded={reviewing} disabled={!!pending} onclick={() => {
						reviewing = !reviewing;
						selectedOffer = undefined;
					}}>{labels.changePlan}</Button>
				{/if}
				{#if canChangePlan}
					<Button size="sm" variant={canResume ? "outline" : "default"} onclick={changePlan}>
						{labels.changePlan}
					</Button>
				{/if}
				{#if canCancel}
					{#key subscriptionId ?? subscription.planName}
						<PortalConfirmation
							label={labels.cancelPlan}
							target={subscription.planName}
							description={labels.cancelDescription ?? defaultCustomerPortalLabels.cancelDescription}
							dismiss={labels.keepSubscription ?? defaultCustomerPortalLabels.keepSubscription}
							disabled={!!pending}
							busy={isPending("cancel", subscriptionId)}
							onConfirm={() => cancelSubscription?.()}
						/>
					{/key}
				{/if}
			</div>
		{:else if !subscription && canChangePlan}
			<div class="senly-customer-portal__actions">
				<Button size="sm" onclick={changePlan}>{labels.choosePlan}</Button>
			</div>
		{/if}
	</section>

	{#if subscription?.scheduledPlan && !subscription.cancelAtPeriodEnd}
		<p role="status" class="senly-customer-portal__note">
			{portalScheduledPlanNote(labels, subscription.scheduledPlan, portalBillingPeriod(subscription, labels))}
		</p>
	{/if}
	{#if reviewing && offers?.length && subscription}
		<section aria-label={labels.changePlan}>
			{#if choice}
				<strong>{choice.name} · {choice.amount} {portalBillingPeriod(subscription, labels)}</strong>
				<p role="status">{planChangeTiming(choice, labels)}</p>
				<div class="senly-customer-portal__actions">
					<Button variant="outline" disabled={!!pending} onclick={() => selectedOffer = undefined}>{labels.planReviewBack ?? defaultCustomerPortalLabels.planReviewBack}</Button>
					<Button disabled={!!pending} onclick={confirmChange}>{portalPlanConfirmationLabel(labels, choice.kind)}</Button>
				</div>
			{:else}
				<ul class="senly-customer-portal__plans">
					{#each offers as offer (offer.priceId)}
						<li class="senly-customer-portal__summary-row">
							<span><strong>{offer.name}</strong> · {offer.amount} {portalBillingPeriod(subscription, labels)}</span>
							<Button size="sm" aria-label={portalPlanActionAriaLabel(labels, offer.kind, offer.name)} onclick={() => selectedOffer = offer}>
								{portalPlanActionLabel(labels, offer.kind)}
							</Button>
						</li>
					{/each}
				</ul>
			{/if}
		</section>
	{/if}

	<dl class="senly-customer-portal__facts">
		{#if !nextCharge && mobileMoney}
			<div class="senly-customer-portal__fact">
				<dt>{labels.paymentMethod}</dt>
				{#if primaryMethod}
					<dd>{portalMethodLabel(primaryMethod)}</dd>
					{#if primaryMethod.detail}
						<dd class="senly-customer-portal__muted">{primaryMethod.detail}</dd>
					{/if}
				{:else}
					<dd>
						{#if canAddMethod}
							<Button size="sm" onclick={addPaymentMethod}>
								{labels.addPaymentMethod}
							</Button>
						{:else}
							{labels.noPaymentMethod}
						{/if}
					</dd>
				{/if}
			</div>
		{/if}
		{#if stablecoinLines && subscription?.collection === "invoice"}
			<div class="senly-customer-portal__fact">
				<dt>{labels.paysWith}</dt>
				<dd>{stablecoinLines.assets}</dd>
				<dd class="senly-customer-portal__muted">{stablecoinLines.networks}</dd>
			</div>
		{/if}
		{#if balanceLines.length > 0}
			<div class="senly-customer-portal__fact">
				<dt>{labels.balances}</dt>
				{#each balanceLines as line (line.currency)}
					<dd>{line.formatted}</dd>
				{/each}
			</div>
		{/if}
		{#if upcomingInvoice}
			<div class="senly-customer-portal__fact">
				<dt>{labels.nextInvoice}</dt>
				<dd>{@render money(upcomingInvoice.amount)}</dd>
				<dd class="senly-customer-portal__muted">{upcomingInvoice.date}</dd>
			</div>
		{/if}
	</dl>

	{#if upcomingInvoice?.lines?.length}
		<section class="senly-customer-portal__section" aria-labelledby={`${id}-upcoming`}>
			<h4 id={`${id}-upcoming`} class="senly-customer-portal__label">
				{labels.upcomingInvoice}
			</h4>
			<dl class="senly-customer-portal__lines">
				{#each upcomingInvoice.lines.slice(0, CUSTOMER_PORTAL_LIMITS.upcomingLines) as line (line.label)}
					<div class="senly-customer-portal__line">
						<dt>{line.label}</dt>
						<dd>{@render money(line.amount)}</dd>
					</div>
				{/each}
			</dl>
		</section>
	{/if}

	{#if usage && usage.length > 0}
		<section class="senly-customer-portal__section" aria-labelledby={`${id}-usage`}>
			<div class="senly-customer-portal__section-head">
				<h4 id={`${id}-usage`} class="senly-customer-portal__label">
					{labels.usageThisPeriod}
				</h4>
				<Button size="sm" variant="secondary" onclick={() => setSection("usage")}>
					{labels.viewUsage}
				</Button>
			</div>
			<ul class="senly-customer-portal__minis">
				{#each usage.slice(0, CUSTOMER_PORTAL_LIMITS.overviewMeters) as meter (meter.id)}
					{@render miniMeter(meter)}
				{/each}
			</ul>
		</section>
	{/if}

	{#if seats}
		<PortalSeatsSection {seats} {labels} onRemove={onRemoveSeat} />
	{/if}

	<section class="senly-customer-portal__section" aria-labelledby={`${id}-invoices`}>
		<div class="senly-customer-portal__section-head">
			<h4 id={`${id}-invoices`} class="senly-customer-portal__label">
				{labels.recentInvoices}
			</h4>
			{#if invoices.length > CUSTOMER_PORTAL_LIMITS.recentInvoices}
				<Button size="sm" variant="secondary" onclick={() => setSection("invoices")}>
					{labels.viewAll}
				</Button>
			{/if}
		</div>
		{@render invoiceTable(invoices.slice(0, CUSTOMER_PORTAL_LIMITS.recentInvoices), false)}
	</section>
{/snippet}

{#snippet plansView(planList: PricingPlan[])}
	<ul class="senly-customer-portal__plans">
		{#each planList as plan (plan.id)}
			{const price = $derived(portalPlanPrice(plan, interval))}
			{const action = $derived(portalPlanAction(subscription, currentId, plan, price.interval))}
			{const current = $derived(action.isCurrent)}
			{const actionLabel = $derived(portalPlanActionLabel(labels, action.kind))}
			<li
				class="senly-customer-portal__plan-row"
				data-current={current ? "" : undefined}
				data-highlighted={plan.highlighted && !current ? "" : undefined}
			>
				<div class="senly-customer-portal__plan-row-main">
					<div class="senly-customer-portal__plan-row-title">
						<span class="senly-customer-portal__plan-row-name">{plan.name}</span>
						{#if current}
							{@render statusPill("success", labels.currentPlanBadge)}
						{:else if plan.badge}
							<span class="senly-customer-portal__plan-row-badge">{plan.badge}</span>
						{/if}
					</div>
					{#if plan.description}
						<span class="senly-customer-portal__plan-row-description">{plan.description}</span>
					{/if}
				</div>
				<p class="senly-customer-portal__plan-row-price">
					<span class="senly-customer-portal__plan-row-amount">{@render money(price.amount)}</span>
					{#if showsPricePeriod(price.amount)}
						<span class="senly-customer-portal__muted">
							{price.interval === "yearly" ? labels.perYear : labels.perMonth}
						</span>
					{/if}
				</p>
				<div class="senly-customer-portal__plan-row-action">
					{#if !current}
						<Button
							size="sm"
							variant={action.kind === "upgrade" ||
							(action.kind === "subscribe" && plan.highlighted)
								? "default"
								: "outline"}
							class="senly-customer-portal__plan-row-button"
							aria-label={portalPlanActionAriaLabel(labels, action.kind, plan.name)}
							onclick={(event) => openCheckout(plan.id, event.currentTarget)}
						>
							{actionLabel}
						</Button>
					{/if}
				</div>
			</li>
		{/each}
	</ul>
	{#if plansNote}
		<p class="senly-customer-portal__note"><RenderNode node={plansNote} /></p>
	{/if}
	<PlanMatrix plans={planList} {currentId} {labels} />
{/snippet}

{#snippet methodsView()}
	{#if payableInvoices.length > 0}
		<section class="senly-customer-portal__section" aria-label={paymentOptions}>
			<h4 class="senly-customer-portal__label">{paymentOptions}</h4>
			{@render invoiceTable(payableInvoices, false)}
		</section>
	{/if}
	{#each methodGroups as group (group.key)}
		<section class="senly-customer-portal__section" aria-label={group.label}>
			<h4 class="senly-customer-portal__group-title">
				{group.label}
				{#if group.currency}
					<span class="senly-customer-portal__muted">{group.currency}</span>
				{/if}
			</h4>
			<ul class="senly-customer-portal__methods">
				{#each group.methods as method, index (method.id ?? index)}
					{@render methodRow(method, true)}
				{/each}
			</ul>
		</section>
	{/each}
	{#if methodGroups.length > 0 && addsMethodInline}
		{@render addMethod("saved")}
	{/if}
	{#if mobileMoney && methodGroups.length === 0 && (!payableInvoices.length || canAddMethod || addsMethodInline)}
		<div class="senly-customer-portal__stack">
			<p class="senly-customer-portal__empty">{labels.noPaymentMethod}</p>
			{#if addsMethodInline}
				{@render addMethod("empty")}
			{/if}
		</div>
	{/if}
	{#if stablecoinLines}
		<PortalStablecoinSection lines={stablecoinLines} {labels} />
	{/if}
	{#if billingDetails}
		<section class="senly-customer-portal__section" aria-labelledby={`${id}-details`}>
			<div class="senly-customer-portal__section-head">
				<h4 id={`${id}-details`} class="senly-customer-portal__label">
					{labels.billingDetails}
				</h4>
				{#if onEditBillingDetails}
					<Button
						size="sm"
						variant="info"
						aria-label={labels.editBillingDetails + " " + labels.billingDetails}
						onclick={() => onEditBillingDetails()}
					>
						<PortalIcon name="pencil" />
						{labels.editBillingDetails}
					</Button>
				{/if}
			</div>
			<dl class="senly-customer-portal__details">
				{#each billingRows as [label, value] (label)}
					{#if value}
						<div class="senly-customer-portal__detail">
							<dt>{label}</dt>
							<dd>{value}</dd>
						</div>
					{/if}
				{/each}
			</dl>
		</section>
	{/if}
{/snippet}

{#snippet addMethod(groupKey: string)}
	{#if methodConfirmation?.status === "awaiting_approval"}
		<p
			role="status"
			class="senly-customer-portal__add-method senly-customer-portal__add-method-status"
		>
			{methodConfirmation.amount === null
				? fill(labels.methodAwaitingApprovalNoAmount, { phone: methodConfirmation.phone })
				: fill(labels.methodAwaitingApproval, {
						amount: methodConfirmation.amount,
						phone: methodConfirmation.phone,
					})}
		</p>
	{:else if methodConfirmation?.status === "not_approved" && addFormGroup !== groupKey}
		<div class="senly-customer-portal__add-method">
			<p role="status" class="senly-customer-portal__add-method-status">
				{fill(labels.methodNotApproved, { phone: methodConfirmation.phone })}
			</p>
			<div class="senly-customer-portal__method-actions">
				<Button size="sm" onclick={() => sendAgain(groupKey)}>
					{labels.sendAgainLabel}
				</Button>
				<Button size="sm" variant="secondary" onclick={() => client?.dismissMethodConfirmation()}>
					{labels.cancelLabel}
				</Button>
			</div>
		</div>
	{:else if addFormGroup === groupKey}
		<form
			class="senly-customer-portal__add-method senly-customer-portal__add-method-form"
			novalidate
			onsubmit={submitAddMethod}
		>
			{#if clientData?.phoneConfirmation}
				<p class="senly-customer-portal__muted">{clientData.phoneConfirmation.label} · {clientData.phoneConfirmation.amount}</p>
			{/if}
			<label class="senly-customer-portal__label">
				{labels.phoneNumberLabel}
				<input
					bind:this={phoneInput}
					bind:value={phoneValue}
					class="senly-customer-portal__add-method-input"
					type="tel"
					autocomplete="tel"
					inputmode="tel"
					aria-invalid={phoneError ? "true" : undefined}
					aria-describedby={phoneError ? `${id}-add-phone-error` : undefined}
				/>
			</label>
			{#if phoneError}
				<p id={`${id}-add-phone-error`} class="senly-customer-portal__add-method-error">
					{phoneError}
				</p>
			{/if}
			<div class="senly-customer-portal__method-actions">
				<Button
					size="sm"
					type="submit"
					disabled={addingMethod}
					aria-busy={addingMethod || undefined}
				>
					{labels.sendPromptLabel}
				</Button>
				<Button size="sm" variant="secondary" type="button" onclick={closeAddForm}>
					{labels.cancelLabel}
				</Button>
			</div>
		</form>
	{:else}
		<div class="senly-customer-portal__add-method">
			<Button
				bind:ref={addNumberButton}
				size="sm"
				onclick={() => openAddForm(groupKey)}
			>
				{labels.addNumber}
			</Button>
		</div>
	{/if}
{/snippet}

{#snippet invoicesView()}
	<div class="senly-customer-portal__stack">
		{#if invoiceSummary}
			<dl class="senly-customer-portal__totals">
				<div class="senly-customer-portal__total">
					<dt class="senly-customer-portal__label">{labels.paidThisYear}</dt>
					<dd>{@render money(invoiceSummary.paidThisYear)}</dd>
					{#if invoiceSummary.paidCount !== undefined}
						<dd class="senly-customer-portal__total-note">
							{portalCountNote(
								pluralRules,
								invoiceSummary.paidCount,
								labels.paidInvoicesOne,
								labels.paidInvoices,
							)}
						</dd>
					{/if}
				</div>
				{#if invoiceSummary.outstanding !== undefined}
					<div class="senly-customer-portal__total">
						<dt class="senly-customer-portal__label">{labels.outstanding}</dt>
						<dd data-tone={hasOutstanding ? "destructive" : undefined}>
							{@render money(invoiceSummary.outstanding)}
						</dd>
						<dd class="senly-customer-portal__total-note">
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
				{/if}
				{#if upcomingInvoice}
					<div class="senly-customer-portal__total">
						<dt class="senly-customer-portal__label">{labels.nextInvoice}</dt>
						<dd>{@render money(upcomingInvoice.amount)}</dd>
						<dd class="senly-customer-portal__total-note">{upcomingInvoice.date}</dd>
					</div>
				{/if}
			</dl>
		{/if}
		{@render invoiceTable(filteredInvoices, true)}
	</div>
{/snippet}

{#snippet usageView(meters: UsageMeter[])}
	{#if usagePeriod}
		<div class="senly-customer-portal__line senly-customer-portal__line--period">
			<span class="senly-customer-portal__label">{labels.billingPeriod}</span>
			<span>{usagePeriod}</span>
		</div>
	{/if}
	<UsageMeters
		{meters}
		title={labels.usage}
		emptyLabel={labels.noUsage}
		class="senly-customer-portal__usage"
	/>
	{#if usageHistory}
		<UsageChart
			title={labels.usageHistory}
			data={usageHistory.data}
			series={usageHistory.series}
			class="senly-customer-portal__chart"
		/>
	{/if}
	{#if usageCharges !== undefined}
		<div class="senly-customer-portal__line senly-customer-portal__line--charges">
			<span>{labels.usageCharges}</span>
			<span>{@render money(usageCharges)}</span>
		</div>
	{/if}
	{#if usageAlerts}
		<PortalAlertsSection
			alerts={usageAlerts}
			{meters}
			email={account?.email ?? customer?.email}
			{labels}
			onAdd={onAddUsageAlert}
			onUpdate={onUpdateUsageAlert}
			onDelete={onDeleteUsageAlert}
		/>
	{/if}
{/snippet}

{#snippet identity(person: CustomerPortalCustomer)}
	<span class="senly-customer-portal__customer">
		<span class="senly-customer-portal__customer-name" title={person.name}>{person.name}</span>
		<span class="senly-customer-portal__muted" title={person.email}>{person.email}</span>
	</span>
{/snippet}

{#snippet navigation(person: CustomerPortalCustomer)}
	<nav aria-label={labels.navigation} class="senly-customer-portal__nav-wrap">
		<ul class="senly-customer-portal__nav">
			{#each nav as item (item.id)}
				<li>
					<Button
						variant="ghost"
						class={cn("senly-customer-portal__nav-item", item.id === "account" && "senly-customer-portal__profile")}
						aria-label={item.id === "account" ? item.label : undefined}
						aria-current={item.id === active.id ? "page" : undefined}
						onclick={() => selectSection(item.id)}
					>
						<PortalIcon name={sectionIcons[item.id]} />
						<span>{item.label}</span>
						{#if item.id === "account"}
							{@render identity(person)}
							<PortalIcon name="chevron-right" />
						{/if}
					</Button>
				</li>
			{/each}
		</ul>
	</nav>
	<div class="senly-customer-portal__sidebar-foot">
		{#if !account}
			{@render identity(person)}
		{/if}
		<p class="senly-customer-portal__powered">{labels.poweredBy} <strong>Senly</strong></p>
	</div>
{/snippet}

{#key client}
<div
	data-slot="customer-portal"
	class={cn("senly-customer-portal", className)}
	{...rest}
	onkeydown={handleKeydown}
>
	{#if showsContent && customer}
	<div class="senly-customer-portal__frame">
		<aside class="senly-customer-portal__sidebar">
			<Button
				bind:ref={menuButton}
				class="senly-customer-portal__menu"
				variant="ghost"
				size="icon-sm"
				aria-label={labels.navigation}
				aria-haspopup="dialog"
				onclick={() => menuOpen = true}
			>
				<PortalIcon name="menu" />
			</Button>
			<Sheet bind:open={menuOpen}>
				<SheetContent
					side="left"
					onCloseAutoFocus={(event) => {
						event.preventDefault();
						const target = focusPane ? paneTitle : menuButton;
						focusPane = false;
						target?.focus({ preventScroll: true });
					}}
				>
					<SheetTitle>{labels.navigation}</SheetTitle>
					{@render navigation(customer)}
				</SheetContent>
			</Sheet>
			<div class="senly-customer-portal__brand">
				<h2 class="senly-customer-portal__title"><RenderNode node={title} /></h2>
				{#if description}
					<p class="senly-customer-portal__description"><RenderNode node={description} /></p>
				{/if}
			</div>
			{@render navigation(customer)}
		</aside>

		<div class="senly-customer-portal__main" inert={drawerOpen}>
			<header class="senly-customer-portal__pane-header">
				{#if active.id !== "overview"}
					<button
						type="button"
						class="senly-customer-portal__back"
						aria-label={labels.back}
						onclick={() => setSection("overview")}
					>
						<PortalIcon name="back" />
					</button>
				{/if}
				<h3 bind:this={paneTitle} tabindex="-1" class="senly-customer-portal__pane-title">{active.label}</h3>
				{#if active.id === "plans" && hasYearlyPricing(plans ?? [])}
					<label id={`${id}-annual`} class="senly-customer-portal__annual">
						<Switch
							aria-labelledby={`${id}-annual`}
							checked={interval === "yearly"}
							onCheckedChange={(checked) => (interval = checked ? "yearly" : "monthly")}
						/>
						{labels.billedAnnually}
					</label>
				{/if}
				{#if active.id === "payment-methods" && canAddMethod && mobileMoney}
					<Button
						size="sm"
						class="senly-customer-portal__add"
						aria-label={labels.addPaymentMethod}
						onclick={addPaymentMethod}
					>
						<PortalIcon name="plus" />
						<span class="senly-customer-portal__add-label">{labels.addPaymentMethod}</span>
					</Button>
				{/if}
				{#if active.id === "invoices" && invoices.length > 0}
					<div
						role="group"
						aria-label={labels.invoiceFilter}
						class="senly-customer-portal__filter"
						data-filter={invoiceFilter}
					>
						<span aria-hidden="true" class="senly-customer-portal__filter-thumb"></span>
						{#each invoiceFilters as filter (filter.id)}
							<button
								type="button"
								class="senly-customer-portal__filter-item"
								aria-pressed={filter.id === invoiceFilter}
								onclick={() => (invoiceFilter = filter.id)}
							>
								{filter.label}
							</button>
						{/each}
					</div>
				{/if}
			</header>
			{#if snapshot?.actionError}
				<p role="alert" class="senly-customer-portal__action-error">{snapshot.actionError}</p>
			{/if}
			{#key active.id}
				<ScrollFadeList class="senly-customer-portal__body">
					<div class="senly-customer-portal__panel" data-section={active.id}>
						{#if active.id === "overview"}
							{@render overview()}
						{:else if active.id === "plans"}
							{#if plans && hasPlans}
								{@render plansView(plans)}
							{/if}
						{:else if active.id === "payment-methods"}
							{@render methodsView()}
						{:else if active.id === "invoices"}
							{@render invoicesView()}
						{:else if active.id === "usage"}
							{@render usageView(usage ?? [])}
						{:else if active.id === "access" && access}
							<PortalAccessView {access} {labels} />
						{:else if active.id === "agents" && agentOrders}
							<PortalAgentsView
								orders={agentOrders}
								{labels}
								{format}
								{locales}
								onApprove={onApproveAgentOrder}
								onReject={onRejectAgentOrder}
							/>
						{:else if active.id === "account" && account}
							<PortalAccountView {account} {labels} onSave={onSaveAccount} />
						{/if}
					</div>
				</ScrollFadeList>
			{/key}
		</div>
	</div>

	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
	<div
		class="senly-customer-portal__scrim"
		data-open={drawerOpen || undefined}
		aria-hidden="true"
		onclick={closeDrawer}
	></div>
	<div
		role="dialog"
		aria-modal="true"
		aria-labelledby={`${id}-checkout`}
		class={cn(
			"senly-customer-portal__drawer",
			activeInvoiceId !== null && "senly-customer-portal__drawer--checkout",
		)}
		data-open={drawerOpen || undefined}
		inert={!drawerOpen}
	>
		<header class="senly-customer-portal__drawer-header">
			<h3 id={`${id}-checkout`} class="senly-customer-portal__pane-title">{drawerAction.title}</h3>
			<button
				bind:this={closeButton}
				type="button"
				class="senly-customer-portal__back"
				aria-label={labels.closeCheckout}
				onclick={closeDrawer}
			>
				<PortalIcon name="close" />
			</button>
		</header>
		{#if activeInvoiceId !== null}
			<div class="senly-customer-portal__drawer-checkout">
				{#if invoiceClient}
					<Checkout
						merchant={{
							name: typeof title === "string" ? title : CUSTOMER_PORTAL_DEFAULTS.title,
						}}
						product={{
							name: activeInvoice ? activeInvoice.number : labels.checkout,
						}}
						price={activeInvoice?.amount ?? ""}
						total={activeInvoice?.amount ?? ""}
						client={invoiceClient}
						savedMethods={chargeableSavedMethods}
						defaultEmail={billingDetails?.email ?? customer.email}
						defaultFirstName={customerNameParts.firstName}
						defaultLastName={customerNameParts.lastName}
						defaultPhoneNumber={billingDetails?.phone ?? ""}
						{locales}
						{wallets}
						{checkWalletBalance}
						{fundingLinks}
						onContinue={closeDrawer}
					/>
				{/if}
			</div>
		{:else if drawerPlan && drawerPrice}
			<div class="senly-customer-portal__drawer-body">
				<dl class="senly-customer-portal__summary">
					<div
						class="senly-customer-portal__summary-row senly-customer-portal__summary-row--plan"
					>
						<dt>{portalCheckoutPlanLabel(drawerPlan.name)}</dt>
						<dd>
							<span class="senly-customer-portal__summary-amount"
								>{@render money(drawerPrice.amount)}</span
							>
							{#if showsPricePeriod(drawerPrice.amount)}
								<span class="senly-customer-portal__muted">
									{drawerPrice.interval === "yearly" ? labels.perYear : labels.perMonth}
								</span>
							{/if}
						</dd>
					</div>
					<div class="senly-customer-portal__summary-row">
						<dt>{labels.subtotal}</dt>
						<dd>{@render money(drawerPrice.amount)}</dd>
					</div>
					<div
						class="senly-customer-portal__summary-row senly-customer-portal__summary-row--total"
					>
						<dt>{labels.totalDueToday}</dt>
						<dd>{@render money(drawerPrice.amount)}</dd>
					</div>
				</dl>
				{#if drawerAction.note}
					<p class="senly-customer-portal__note">{drawerAction.note}</p>
				{/if}
				{#if primaryMethod}
					<div class="senly-customer-portal__pay-with-group">
						<span class="senly-customer-portal__label">{labels.payWith}</span>
						<div class="senly-customer-portal__pay-with">
							{@render methodSummary(primaryMethod)}
						</div>
					</div>
				{/if}
				<Button
					class="senly-customer-portal__subscribe"
					onclick={() => onSubscribe?.(drawerPlan.id, drawerPrice.interval)}
				>
					{drawerAction.label}
				</Button>
			</div>
		{/if}
	</div>
	{:else if client}
		<div class="senly-customer-portal__frame">
			<aside class="senly-customer-portal__sidebar">
				<div class="senly-customer-portal__brand">
					<h2 class="senly-customer-portal__title"><RenderNode node={title} /></h2>
					{#if description}
						<p class="senly-customer-portal__description"><RenderNode node={description} /></p>
					{/if}
				</div>
				<div class="senly-customer-portal__sidebar-foot">
					<p class="senly-customer-portal__powered">{labels.poweredBy} <strong>Senly</strong></p>
				</div>
			</aside>
			<div class="senly-customer-portal__main">
				<div class="senly-customer-portal__body">
					<div class="senly-customer-portal__state">
						{#if snapshot?.status === "error"}
							<p role="status">{labels.portalLoadErrorMessage}</p>
							<Button
								variant="outline"
								class="senly-customer-portal__state-retry"
								onclick={() => void client.refresh()}
							>
								{labels.portalRetryLabel}
							</Button>
						{:else}
							<p role="status">
								{snapshot?.status === "expired"
									? labels.portalExpiredMessage
									: labels.portalLoadingMessage}
							</p>
						{/if}
					</div>
				</div>
			</div>
		</div>
	{/if}
</div>
{/key}

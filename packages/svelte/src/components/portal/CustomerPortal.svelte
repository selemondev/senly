<script lang="ts" module>
	import type {
		AnimatedNumberFormat,
		CheckoutClient,
		CustomerPortalBalancesInput,
		CustomerPortalBillingDetails,
		CustomerPortalCustomer,
		CustomerPortalInvoice as CoreCustomerPortalInvoice,
		CustomerPortalInvoiceCheckout,
		CustomerPortalInvoiceSummary as CoreCustomerPortalInvoiceSummary,
		CustomerPortalLabels,
		CustomerPortalNetwork as CoreCustomerPortalNetwork,
		CustomerPortalPaymentMethod as CoreCustomerPortalPaymentMethod,
		CustomerPortalSection,
		CustomerPortalSubscription as CoreCustomerPortalSubscription,
		CustomerPortalUpcomingInvoice as CoreCustomerPortalUpcomingInvoice,
		CustomerPortalUsageHistory,
		PricingInterval,
		PricingPlan as CorePricingPlan,
		UsageMeter,
	} from "@senly/billing-core";
	import type { HTMLAttributes } from "svelte/elements";

	import type { RenderableNode } from "../../internal/RenderNode.svelte";

	export type {
		CustomerPortalBalance,
		CustomerPortalBalanceLine,
		CustomerPortalBalancesInput,
		CustomerPortalBillingDetails,
		CustomerPortalCustomer,
		CustomerPortalInvoiceCheckout,
		CustomerPortalInvoiceStatus,
		CustomerPortalLabels,
		CustomerPortalSection,
		CustomerPortalSubscriptionStatus,
		CustomerPortalUsageHistory,
	} from "@senly/billing-core";

	export type CustomerPortalSubscription = CoreCustomerPortalSubscription<RenderableNode>;
	export type CustomerPortalNetwork = CoreCustomerPortalNetwork<RenderableNode>;
	export type CustomerPortalPaymentMethod = CoreCustomerPortalPaymentMethod<RenderableNode>;
	export type CustomerPortalInvoice = CoreCustomerPortalInvoice<RenderableNode>;
	export type CustomerPortalUpcomingInvoice = CoreCustomerPortalUpcomingInvoice<RenderableNode>;
	export type CustomerPortalInvoiceSummary = CoreCustomerPortalInvoiceSummary<RenderableNode>;
	type PricingPlan = CorePricingPlan<RenderableNode>;

	export type CustomerPortalProps = Omit<HTMLAttributes<HTMLDivElement>, "title"> & {
		customer: CustomerPortalCustomer;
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
		format?: AnimatedNumberFormat;
		locales?: string;
	};
</script>

<script lang="ts">
	import {
		canCancelPortalSubscription,
		canResumePortalSubscription,
		CUSTOMER_PORTAL_DEFAULTS,
		CUSTOMER_PORTAL_LIMITS,
		type CustomerPortalInvoiceFilter,
		type CustomerPortalTone,
		defaultCustomerPortalLabels,
		filterPortalInvoices,
		formatNumber,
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
		portalInterval,
		portalInvoiceFilters,
		portalInvoiceStatus,
		portalMethodLabel,
		portalNav,
		portalOpenInvoiceCount,
		portalPayInvoiceLabel,
		portalPaymentMethods,
		portalPeriodLine,
		portalPlanPrice,
		portalPrimaryPaymentMethod,
		portalSubscribeLabel,
		portalSubscriptionStatus,
		portalViewInvoiceLabel,
		revealPortalNavItem,
		showsPricePeriod,
	} from "@senly/billing-core";
	import type { Snippet } from "svelte";
	import { onDestroy, untrack } from "svelte";

	import RenderNode from "../../internal/RenderNode.svelte";
	import { Badge } from "@senly/ui/svelte/badge";
	import { Button } from "@senly/ui/svelte/button";
	import { cn } from "@senly/ui/svelte";
	import { Switch } from "@senly/ui/svelte/switch";
	import Checkout from "../checkout/Checkout.svelte";
	import UsageChart from "../usage/UsageChart.svelte";
	import UsageMeters from "../usage/UsageMeters.svelte";
	import AnimatedNumber from "./AnimatedNumber.svelte";
	import HoldToConfirm from "./HoldToConfirm.svelte";
	import PlanMatrix from "./PlanMatrix.svelte";
	import PortalIcon, { type PortalIconName } from "./PortalIcon.svelte";
	import ScrollFadeList from "./ScrollFadeList.svelte";

	let {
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
		format,
		locales,
		class: className,
		onkeydown,
		...rest
	}: CustomerPortalProps = $props();

	const sectionIcons: Record<CustomerPortalSection, PortalIconName> = {
		overview: "overview",
		plans: "plans",
		"payment-methods": "phone",
		invoices: "invoice",
		usage: "usage",
	};

	const labels = $derived({ ...defaultCustomerPortalLabels, ...labelOverrides });
	const id = $props.id();

	const initialSection = untrack(() => defaultSection);
	const currentSection = $derived(section === undefined ? initialSection : section);
	const currentCheckoutId = $derived(checkoutPlanId === undefined ? null : checkoutPlanId);
	let interval = $state<PricingInterval>(untrack(() => portalInterval(subscription)));
	let invoiceFilter = $state<CustomerPortalInvoiceFilter>("all");

	let navList = $state<HTMLUListElement | null>(null);
	let pill = $state<HTMLSpanElement | null>(null);
	let closeButton = $state<HTMLButtonElement | null>(null);
	let returnFocus: HTMLElement | null = null;
	let lastPlan = $state<PricingPlan | undefined>();

	function setSection(next: CustomerPortalSection) {
		if (Object.is(next, currentSection)) return;
		section = next;
		onSectionChange?.(next);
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

	const nav = $derived(portalNav(labels, { plans: hasPlans, usage: Boolean(usage) }));
	const active = $derived(portalActiveNavItem(nav, currentSection));

	const checkoutPlan = $derived(plans?.find((plan) => plan.id === currentCheckoutId));
	const drawerPlan = $derived(checkoutPlan ?? lastPlan);
	let activeInvoiceId = $state<string | null>(null);
	let invoiceClient = $state.raw<CheckoutClient | null>(null);
	let invoiceSeq = 0;
	let portalUnmounted = false;

	onDestroy(() => {
		portalUnmounted = true;
		invoiceSeq += 1;
		invoiceClient?.destroy();
		invoiceClient = null;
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
	const activeInvoice = $derived(
		activeInvoiceId ? invoices.find((invoice) => invoice.id === activeInvoiceId) : undefined,
	);
	const chargeableSavedMethods = $derived(portalChargeableSavedMethods(methods));
	const customerNameParts = $derived(portalCustomerNameParts(customer.name));
	const balanceLines = $derived(portalBalanceLines(balances, locales));
	const drawerOpen = $derived(checkoutPlan !== undefined || activeInvoiceId !== null);
	const drawerPrice = $derived(drawerPlan ? portalPlanPrice(drawerPlan, interval) : undefined);

	$effect.pre(() => {
		if (checkoutPlan) lastPlan = checkoutPlan;
	});

	$effect(() => {
		void active.id;
		void nav.length;
		const list = navList;
		const pillEl = pill;
		if (!list || !pillEl) return;
		const place = () => {
			const item = list.querySelector<HTMLElement>("[aria-current='page']");
			if (!item) return;
			pillEl.style.width = `${item.offsetWidth}px`;
			pillEl.style.height = `${item.offsetHeight}px`;
			pillEl.style.transform = `translate(${item.offsetLeft}px, ${item.offsetTop}px)`;
		};
		place();
		const item = list.querySelector<HTMLElement>("[aria-current='page']");
		if (item && list.parentElement) revealPortalNavItem(list.parentElement, item);
		pillEl.dataset.ready = "";
		const observer = new ResizeObserver(place);
		observer.observe(list);
		return () => observer.disconnect();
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
	const canCancel = $derived(
		canCancelPortalSubscription(subscription) && onCancelSubscription !== undefined,
	);
	const canResume = $derived(
		canResumePortalSubscription(subscription) && onResumeSubscription !== undefined,
	);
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
					data-interactive={onViewInvoice ? "" : undefined}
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
							{@const view = onViewInvoice
								? () => onViewInvoice(invoice.id)
								: undefined}
							{@const status = portalInvoiceStatus[invoice.status]}
							<tr
								class="senly-customer-portal__invoice"
								onclick={view ? (event) => onInvoiceRowClick(event, view) : undefined}
							>
								<td class="senly-customer-portal__invoice-main">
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
								<td>
									{@render statusPill(status.tone, status.label)}
								</td>
								<td class="senly-customer-portal__invoice-amount">
									<RenderNode node={invoice.amount} />
								</td>
								<td class="senly-customer-portal__invoice-action">
									{#if isInvoicePayable(invoice.status) && payInvoiceAction}
										<Button
											size="sm"
											aria-label={portalPayInvoiceLabel(labels, invoice.number)}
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
	{@const logo = method.network?.logo}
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
	{@const onMakeDefault = manageable ? onMakeDefaultPaymentMethod : undefined}
	{@const onRemove = manageable ? onRemovePaymentMethod : undefined}
	{@const manage = !method.isDefault && (onMakeDefault || onRemove)}
	<li class="senly-customer-portal__method">
		{@render methodSummary(method, method.isDefault ? defaultBadge : undefined)}
		{#if manage || onUpdatePaymentMethod}
		<div class="senly-customer-portal__method-actions">
			{#if manage}
				{#if onMakeDefault}
					<Button size="sm" variant="secondary" onclick={() => onMakeDefault(method.id)}>
						{labels.makeDefault}
					</Button>
				{/if}
				{#if onRemove}
					<HoldToConfirm
						class="senly-customer-portal__danger"
						tone="destructive"
						label={labels.removeMethod}
						holdLabel={labels.holdToRemove}
						hint={labels.holdHint}
						undoLabel={labels.undo}
						pendingAnnouncement={labels.removePending}
						onConfirm={() => onRemove(method.id)}
					/>
				{/if}
			{:else}
				<Button size="sm" variant="secondary" onclick={() => onUpdatePaymentMethod?.(method.id)}>
					{labels.updatePaymentMethod}
				</Button>
			{/if}
		</div>
		{/if}
	</li>
{/snippet}

{#snippet miniMeter(meter: UsageMeter)}
	{@const view = meterView(meter, formatNumber)}
	<li class="senly-customer-portal__mini" data-tone={view.tone}>
		<span class="senly-customer-portal__mini-head">
			<span class="senly-customer-portal__mini-name">{meter.name}</span>
			<span class="senly-customer-portal__muted"
				>{view.used}{view.limit === undefined ? ` ${meter.unit}` : ` / ${view.limit}`}</span
			>
		</span>
		<span class="senly-customer-portal__mini-track" aria-hidden="true">
			<span
				class="senly-customer-portal__mini-fill"
				style:transform={`scaleX(${Math.min(view.ratio ?? 0, 1)})`}
			></span>
		</span>
	</li>
{/snippet}

{#snippet overview()}
	<section class="senly-customer-portal__section" aria-labelledby={`${id}-plan`}>
		<h4 id={`${id}-plan`} class="senly-customer-portal__label">{labels.currentPlan}</h4>
		{#if subscription}
			{@const status = portalSubscriptionStatus[subscription.status]}
			<div class="senly-customer-portal__plan">
				<div class="senly-customer-portal__plan-main">
					<div class="senly-customer-portal__plan-name-row">
						<span class="senly-customer-portal__plan-name">{subscription.planName}</span>
						{@render statusPill(status.tone, status.label)}
					</div>
					<p class="senly-customer-portal__price">
						<span class="senly-customer-portal__amount">{@render money(subscription.amount)}</span>
						<span class="senly-customer-portal__muted">
							{subscription.interval === "year" ? labels.perYear : labels.perMonth}
						</span>
					</p>
					{#if period}
						<p class="senly-customer-portal__muted">{period}</p>
					{/if}
				</div>
			{#if canResume || canChangePlan || canCancel}
			<div class="senly-customer-portal__actions">
				{#if canResume}
					<Button onclick={() => onResumeSubscription?.()}>{labels.resumePlan}</Button>
				{/if}
				{#if canChangePlan}
					<Button variant={canResume ? "outline" : "default"} onclick={changePlan}>
						{labels.changePlan}
					</Button>
				{/if}
					{#if canCancel}
						<HoldToConfirm
							class="senly-customer-portal__danger"
							tone="destructive"
							label={labels.cancelPlan}
							holdLabel={labels.holdToCancel}
							hint={labels.holdHint}
							undoLabel={labels.undo}
							pendingAnnouncement={labels.cancelPending}
							onConfirm={() => onCancelSubscription?.()}
						/>
					{/if}
			</div>
			{/if}
			</div>
		{:else}
			<div class="senly-customer-portal__plan">
				<div class="senly-customer-portal__plan-main">
					<span class="senly-customer-portal__plan-name">{labels.noPlan}</span>
					<p class="senly-customer-portal__muted">{labels.noPlanDescription}</p>
				</div>
				{#if canChangePlan}
					<Button onclick={changePlan}>{labels.choosePlan}</Button>
				{/if}
			</div>
		{/if}
	</section>

	{#if balanceLines.length > 0}
		<section class="senly-customer-portal__section" aria-labelledby={`${id}-balances`}>
			<h4 id={`${id}-balances`} class="senly-customer-portal__label">
				{labels.balances}
			</h4>
			<ul class="senly-customer-portal__balances">
				{#each balanceLines as line (line.currency)}
					<li class="senly-customer-portal__balance-row">
						<span class="senly-customer-portal__balance-currency">{line.currency}</span>
						<span class="senly-customer-portal__balance-amount">{line.formatted}</span>
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	{#if upcomingInvoice}
		<section class="senly-customer-portal__section" aria-labelledby={`${id}-upcoming`}>
			<h4 id={`${id}-upcoming`} class="senly-customer-portal__label">
				{labels.upcomingInvoice}
			</h4>
			<dl class="senly-customer-portal__lines">
				<div class="senly-customer-portal__line senly-customer-portal__line--total">
					<dt>{labels.nextCharge} {upcomingInvoice.date}</dt>
					<dd>{@render money(upcomingInvoice.amount)}</dd>
				</div>
				{#each upcomingInvoice.lines?.slice(0, CUSTOMER_PORTAL_LIMITS.upcomingLines) ?? [] as line (line.label)}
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

	<section class="senly-customer-portal__section" aria-labelledby={`${id}-method`}>
		<h4 id={`${id}-method`} class="senly-customer-portal__label">{labels.paymentMethod}</h4>
		{#if primaryMethod}
			<ul class="senly-customer-portal__methods">
				{@render methodRow({ ...primaryMethod, isDefault: false }, false)}
			</ul>
		{:else}
			<div class="senly-customer-portal__plan">
				<p class="senly-customer-portal__muted">{labels.noPaymentMethod}</p>
				{#if canAddMethod}
					<Button size="sm" variant="outline" onclick={addPaymentMethod}>
						{labels.addPaymentMethod}
					</Button>
				{/if}
			</div>
		{/if}
	</section>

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
			{@const price = portalPlanPrice(plan, interval)}
			{@const current = plan.id === currentId}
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
							variant={plan.highlighted ? "default" : "outline"}
							class="senly-customer-portal__plan-row-button"
							aria-label={portalSubscribeLabel(labels, plan.name)}
							onclick={(event) => openCheckout(plan.id, event.currentTarget)}
						>
							{labels.subscribe}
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
	<div class="senly-customer-portal__stack">
		{#if methods.length > 0}
			<ul class="senly-customer-portal__methods">
				{#each methods as method, index (method.id ?? index)}
					{@render methodRow(method, true)}
				{/each}
			</ul>
		{:else}
			<p class="senly-customer-portal__empty">{labels.noPaymentMethod}</p>
		{/if}
	</div>
	{#if billingDetails}
		<section class="senly-customer-portal__section" aria-labelledby={`${id}-details`}>
			<div class="senly-customer-portal__section-head">
				<h4 id={`${id}-details`} class="senly-customer-portal__label">
					{labels.billingDetails}
				</h4>
				{#if onEditBillingDetails}
					<Button size="sm" variant="secondary" onclick={() => onEditBillingDetails()}>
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
{/snippet}

<div
	data-slot="customer-portal"
	class={cn("senly-customer-portal", className)}
	{...rest}
	onkeydown={handleKeydown}
>
	<div class="senly-customer-portal__frame">
		<aside class="senly-customer-portal__sidebar">
			<div class="senly-customer-portal__brand">
				<h2 class="senly-customer-portal__title"><RenderNode node={title} /></h2>
				{#if description}
					<p class="senly-customer-portal__description"><RenderNode node={description} /></p>
				{/if}
			</div>
			<nav aria-label={labels.navigation} class="senly-customer-portal__nav-wrap">
				<span bind:this={pill} aria-hidden="true" class="senly-customer-portal__pill"></span>
				<ul bind:this={navList} class="senly-customer-portal__nav">
					{#each nav as item (item.id)}
						<li>
							<button
								type="button"
								class="senly-customer-portal__nav-item"
								aria-current={item.id === active.id ? "page" : undefined}
								onclick={() => setSection(item.id)}
							>
								<PortalIcon name={sectionIcons[item.id]} />
								<span>{item.label}</span>
							</button>
						</li>
					{/each}
				</ul>
			</nav>
			<div class="senly-customer-portal__sidebar-foot">
				<div class="senly-customer-portal__customer">
					<span class="senly-customer-portal__customer-name" title={customer.name}
						>{customer.name}</span
					>
					<span class="senly-customer-portal__muted" title={customer.email}>{customer.email}</span>
				</div>
				<p class="senly-customer-portal__powered">{labels.poweredBy} <strong>Senly</strong></p>
			</div>
		</aside>

		<main class="senly-customer-portal__main" inert={drawerOpen}>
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
				<h3 class="senly-customer-portal__pane-title">{active.label}</h3>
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
				{#if active.id === "payment-methods" && canAddMethod}
					<Button
						size="sm"
						variant="secondary"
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
						{:else if usage}
							{@render usageView(usage)}
						{/if}
					</div>
				</ScrollFadeList>
			{/key}
		</main>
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
			<h3 id={`${id}-checkout`} class="senly-customer-portal__pane-title">{labels.checkout}</h3>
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
					{labels.subscribe}
				</Button>
			</div>
		{/if}
	</div>
</div>

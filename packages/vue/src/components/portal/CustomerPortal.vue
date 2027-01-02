<script setup lang="ts">
import {
	type AnimatedNumberFormat,
	canCancelPortalSubscription,
	canResumePortalSubscription,
	type CheckoutClient,
	CHECKOUT_DEFAULTS,
	CUSTOMER_PORTAL_DEFAULTS,
	CUSTOMER_PORTAL_LIMITS,
	type CustomerPortalAccess,
	type CustomerPortalAccount,
	type CustomerPortalAccountUpdate,
	type CustomerPortalBalancesInput,
	type CustomerPortalBillingDetails,
	type CustomerPortalClient,
	type CustomerPortalCustomer,
	type CustomerPortalInvoiceCheckout,
	type CustomerPortalInvoiceFilter,
	type CustomerPortalLabels,
	type CustomerPortalSeats,
	type CustomerPortalSection,
	type CustomerPortalStablecoins,
	type CustomerPortalUsageAlert,
	type CustomerPortalUsageAlertInput,
	type CustomerPortalUsageHistory,
	defaultCustomerPortalLabels,
	fill,
	filterPortalInvoices,
	hasPortalAccess,
	hasPortalUsage,
	hasYearlyPricing,
	isInvoicePayable,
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
	portalMethodGroups,
	portalMethodLabel,
	portalNav,
	portalNextCharge,
	portalOpenInvoiceCount,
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
	showsPricePeriod,
	type PricingInterval,
	type StablecoinFamilyClient,
	type StablecoinFundingLinks,
	type UsageMeter,
	validatePortalPhone,
} from "@senly/billing-core";
import { Button } from "@senly/ui/vue/button";
import { Sheet, SheetContent, SheetTitle } from "@senly/ui/vue/sheet";
import { Switch } from "@senly/ui/vue/switch";
import type { FunctionalComponent, VNodeChild } from "vue";
import {
	computed,
	h,
	nextTick,
	onBeforeUnmount,
	onMounted,
	ref,
	shallowRef,
	useId,
	watch,
} from "vue";

import RenderNode from "../../internal/RenderNode";
import Checkout from "../checkout/Checkout.vue";
import { UsageChart, UsageMeters } from "../usage";
import AnimatedNumber from "./AnimatedNumber.vue";
import {
	BackIcon,
	CloseIcon,
	MenuIcon,
	PencilIcon,
	PlusIcon,
} from "./customer-portal-icons";
import type {
	CustomerPortalAgentOrder,
	CustomerPortalInvoice,
	CustomerPortalInvoiceSummary,
	CustomerPortalPaymentMethod,
	CustomerPortalPlan,
	CustomerPortalSubscription,
	CustomerPortalUpcomingInvoice,
} from "./customer-portal-types";
import PortalAccessView from "./PortalAccessView.vue";
import PortalAccountView from "./PortalAccountView.vue";
import PortalAgentsView from "./PortalAgentsView.vue";
import PortalAlertsSection from "./PortalAlertsSection.vue";
import PortalConfirmation from "./PortalConfirmation.vue";
import PortalIdentity from "./PortalIdentity.vue";
import PortalInvoiceTable from "./PortalInvoiceTable.vue";
import PortalMethodRow from "./PortalMethodRow.vue";
import PortalMethodSummary from "./PortalMethodSummary.vue";
import PortalMiniMeter from "./PortalMiniMeter.vue";
import PortalNavigation from "./PortalNavigation.vue";
import PortalPlanMatrix from "./PortalPlanMatrix.vue";
import PortalSeatsSection from "./PortalSeatsSection.vue";
import PortalStablecoinSection from "./PortalStablecoinSection.vue";
import PortalStatusPill from "./PortalStatusPill.vue";
import ScrollFadeList from "./ScrollFadeList.vue";

export type CustomerPortalProps = {
	/** Required without a `client`; with a `client` the portal reads it from the session. */
	customer?: CustomerPortalCustomer;
	/** Loads the portal session and runs its actions; data props are then optional and default actions call it. */
	client?: CustomerPortalClient;
	subscription?: CustomerPortalSubscription;
	paymentMethod?: CustomerPortalPaymentMethod;
	paymentMethods?: CustomerPortalPaymentMethod[];
	invoices?: CustomerPortalInvoice[];
	plans?: CustomerPortalPlan[];
	currentPlanId?: string;
	usage?: UsageMeter[];
	usagePeriod?: string;
	usageHistory?: CustomerPortalUsageHistory;
	usageCharges?: VNodeChild;
	upcomingInvoice?: CustomerPortalUpcomingInvoice;
	plansNote?: VNodeChild;
	billingDetails?: CustomerPortalBillingDetails;
	invoiceSummary?: CustomerPortalInvoiceSummary;
	/** Per-currency customer credit balances, rendered one line per currency. */
	balances?: CustomerPortalBalancesInput;
	/** Resolves a `CheckoutClient` to pay an open invoice inline inside the portal. */
	invoiceCheckout?: CustomerPortalInvoiceCheckout;
	title?: VNodeChild;
	description?: VNodeChild;
	labels?: Partial<CustomerPortalLabels>;
	/** Active section, bound with `v-model:section`. */
	section?: CustomerPortalSection;
	defaultSection?: CustomerPortalSection;
	/** Plan shown in the checkout drawer, bound with `v-model:checkout-plan-id`; `null` closes the drawer. */
	checkoutPlanId?: string | null;
	format?: AnimatedNumberFormat;
	locales?: string;
	onSectionChange?: (section: CustomerPortalSection) => void;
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
};

// Callbacks are props rather than emits so controls such as Pay now and Remove render only when a handler is bound.
const props = withDefaults(defineProps<CustomerPortalProps>(), {
	subscription: undefined,
	paymentMethod: undefined,
	paymentMethods: undefined,
	invoices: () => [],
	plans: undefined,
	currentPlanId: undefined,
	usage: undefined,
	usagePeriod: undefined,
	usageHistory: undefined,
	usageCharges: undefined,
	upcomingInvoice: undefined,
	plansNote: undefined,
	billingDetails: undefined,
	invoiceSummary: undefined,
	balances: undefined,
	invoiceCheckout: undefined,
	title: undefined,
	description: CUSTOMER_PORTAL_DEFAULTS.description,
	labels: undefined,
	section: undefined,
	defaultSection: CUSTOMER_PORTAL_DEFAULTS.defaultSection,
	checkoutPlanId: undefined,
	format: undefined,
	locales: undefined,
	onSectionChange: undefined,
	onCheckoutPlanIdChange: undefined,
	onSubscribe: undefined,
	onChangePlan: undefined,
	onCancelSubscription: undefined,
	onResumeSubscription: undefined,
	onUpdatePaymentMethod: undefined,
	onAddPaymentMethod: undefined,
	onMakeDefaultPaymentMethod: undefined,
	onRemovePaymentMethod: undefined,
	onEditBillingDetails: undefined,
	onViewInvoice: undefined,
	onPayInvoice: undefined,
	access: undefined,
	agentOrders: undefined,
	onApproveAgentOrder: undefined,
	onRejectAgentOrder: undefined,
	seats: undefined,
	onRemoveSeat: undefined,
	usageAlerts: undefined,
	onAddUsageAlert: undefined,
	onUpdateUsageAlert: undefined,
	onDeleteUsageAlert: undefined,
	account: undefined,
	onSaveAccount: undefined,
	stablecoins: undefined,
	wallets: undefined,
	checkWalletBalance: false,
	fundingLinks: undefined,
	customer: undefined,
	client: undefined,
});

const emit = defineEmits<{
	"update:section": [section: CustomerPortalSection];
	"update:checkoutPlanId": [planId: string | null];
}>();

const labels = computed<CustomerPortalLabels>(() => ({
	...defaultCustomerPortalLabels,
	...props.labels,
}));

function isNumericNode(value: VNodeChild): value is number {
	return Object.prototype.toString.call(value) === "[object Number]";
}

const Money: FunctionalComponent<{ value: VNodeChild }> = ({ value }) =>
	isNumericNode(value)
		? h(AnimatedNumber, {
				value,
				format: props.format,
				locales: props.locales,
			})
		: h(RenderNode, { node: value });
Money.props = ["value"];

const id = useId();
const localSection = ref<CustomerPortalSection>(props.defaultSection);
const section = computed(() => props.section ?? localSection.value);
const setSection = (next: CustomerPortalSection) => {
	if (next === section.value) return;
	if (props.section === undefined) localSection.value = next;
	emit("update:section", next);
	props.onSectionChange?.(next);
};
const localCheckoutPlanId = ref<string | null>(null);
const checkoutPlanId = computed(() =>
	props.checkoutPlanId === undefined
		? localCheckoutPlanId.value
		: props.checkoutPlanId,
);
const setCheckoutPlanId = (next: string | null) => {
	if (next === checkoutPlanId.value) return;
	if (props.checkoutPlanId === undefined) localCheckoutPlanId.value = next;
	emit("update:checkoutPlanId", next);
	props.onCheckoutPlanIdChange?.(next);
};
const clientSnapshot = shallowRef(props.client?.getSnapshot() ?? null);
watch(
	() => props.client,
	(client, _, onCleanup) => {
		clientSnapshot.value = client?.getSnapshot() ?? null;
		if (!client) return;
		onCleanup(
			client.subscribe(() => {
				clientSnapshot.value = client.getSnapshot();
			}),
		);
	},
	{ immediate: true },
);
const portalStatus = computed(() =>
	props.client ? (clientSnapshot.value?.status ?? "loading") : "ready",
);
const clientData = computed(() =>
	props.client ? (clientSnapshot.value?.data ?? null) : null,
);
const actionError = computed(() =>
	props.client ? (clientSnapshot.value?.actionError ?? null) : null,
);
const pending = computed(() =>
	props.client ? (clientSnapshot.value?.pending ?? null) : null,
);
const pendingId = (action: "cancel" | "resume" | "pay" | "make_default") =>
	pending.value?.action === action ? pending.value.id : undefined;
const portalTitle = computed<VNodeChild>(
	() =>
		props.title ??
		(props.client ? clientData.value?.merchantName : null) ??
		CUSTOMER_PORTAL_DEFAULTS.title,
);
const methodConfirmation = computed(() =>
	props.client ? (clientSnapshot.value?.methodConfirmation ?? null) : null,
);
const addingMethod = computed(() => pending.value?.action === "add_method");
const portalCustomer = computed(() =>
	props.client ? clientData.value?.customer : props.customer,
);
const portalSubscription = computed<CustomerPortalSubscription | undefined>(
	() => (props.client ? clientData.value?.subscription : props.subscription),
);
const portalInvoices = computed<CustomerPortalInvoice[]>(() =>
	props.client ? (clientData.value?.invoices ?? []) : props.invoices,
);
const portalUsage = computed(() =>
	props.client ? (clientData.value?.usage ?? props.usage) : props.usage,
);
const retry = () => {
	void props.client?.refresh();
};
const cancelAction = computed(() => {
	if (props.onCancelSubscription) return props.onCancelSubscription;
	const client = props.client;
	const subscriptionId = clientData.value?.subscription?.id;
	if (!client || !subscriptionId) return undefined;
	return () => {
		void client.cancelSubscription(subscriptionId);
	};
});
const resumeAction = computed(() => {
	if (props.onResumeSubscription) return props.onResumeSubscription;
	const client = props.client;
	const subscriptionId = clientData.value?.subscription?.id;
	if (!client || !subscriptionId) return undefined;
	return () => {
		void client.resumeSubscription(subscriptionId);
	};
});
const makeDefaultAction = computed(() => {
	if (props.onMakeDefaultPaymentMethod) return props.onMakeDefaultPaymentMethod;
	const client = props.client;
	if (!client) return undefined;
	return (methodId?: string) => {
		if (methodId) void client.makeDefaultPaymentMethod(methodId);
	};
});
const viewInvoiceAction = computed(() => {
	if (props.onViewInvoice) return props.onViewInvoice;
	const client = props.client;
	if (!client) return undefined;
	return (invoiceId: string) => {
		window.open(client.invoicePdfUrl(invoiceId), "_blank", "noopener");
	};
});
const interval = ref<PricingInterval>(portalInterval(portalSubscription.value));
const invoiceFilter = ref<CustomerPortalInvoiceFilter>("all");

const menuOpen = ref(false);
const menuButton = ref<{ $el: HTMLButtonElement }>();
const paneTitle = ref<HTMLElement>();
let followSelection = false;

function selectFromMenu(next: CustomerPortalSection) {
	followSelection = true;
	menuOpen.value = false;
	setSection(next);
}

function restoreMenuFocus() {
	const target = followSelection ? paneTitle.value : menuButton.value?.$el;
	followSelection = false;
	target?.focus({ preventScroll: true });
}

watch(portalStatus, () => {
	menuOpen.value = false;
});
const closeRef = ref<HTMLButtonElement>();
let returnFocus: HTMLElement | null = null;

const hasPlans = computed(
	() => props.plans !== undefined && props.plans.length > 0,
);
const methods = computed(() =>
	portalPaymentMethods(
		props.client ? clientData.value?.paymentMethods : props.paymentMethods,
		props.paymentMethod,
	),
);
const primaryMethod = computed(() =>
	portalPrimaryPaymentMethod(methods.value, props.paymentMethod),
);
const currentId = computed(() =>
	portalCurrentPlanId(
		props.plans,
		portalSubscription.value,
		props.currentPlanId,
	),
);

const nav = computed(() =>
	portalNav(labels.value, {
		plans: hasPlans.value,
		usage: hasPortalUsage(
			portalUsage.value,
			props.usageAlerts,
			props.usageHistory,
			props.usageCharges != null,
			props.usagePeriod,
		),
		access: hasPortalAccess(props.access),
		agents: props.agentOrders !== undefined && props.agentOrders.length > 0,
		account: props.account !== undefined,
	}),
);
const methodGroups = computed(() => portalMethodGroups(methods.value));
const stablecoinLines = computed(() =>
	props.stablecoins
		? portalStablecoinLines(props.stablecoins, labels.value, props.locales)
		: null,
);
const mobileMoneyVisible = computed(
	() => methods.value.length > 0 || !stablecoinLines.value,
);
const planAction = (plan: CustomerPortalPlan) =>
	portalPlanAction(
		portalSubscription.value,
		currentId.value,
		plan,
		portalPlanPrice(plan, interval.value).interval,
	);
const active = computed(() => portalActiveNavItem(nav.value, section.value));
const checkoutPlan = computed(() =>
	props.plans?.find((plan) => plan.id === checkoutPlanId.value),
);
const lastPlan = shallowRef<CustomerPortalPlan>();
watch(
	checkoutPlan,
	(plan) => {
		if (plan) lastPlan.value = plan;
	},
	{ immediate: true },
);
const drawerPlan = computed(() => checkoutPlan.value ?? lastPlan.value);
const activeInvoiceId = ref<string | null>(null);
const invoiceClient = shallowRef<CheckoutClient | null>(null);
let invoiceSeq = 0;
let portalUnmounted = false;

const closeInvoiceCheckout = () => {
	invoiceSeq += 1;
	invoiceClient.value?.destroy();
	invoiceClient.value = null;
	activeInvoiceId.value = null;
};

const closeDrawer = () => {
	setCheckoutPlanId(null);
	closeInvoiceCheckout();
};

const invoiceCheckout = computed(() => {
	if (props.invoiceCheckout) return props.invoiceCheckout;
	const client = props.client;
	if (props.onPayInvoice || !client) return undefined;
	return (invoiceId: string) => client.invoiceCheckout(invoiceId);
});

const handlePayInvoice = (invoiceId: string) => {
	props.onPayInvoice?.(invoiceId);
	const resolveCheckout = invoiceCheckout.value;
	if (!resolveCheckout) return;
	setCheckoutPlanId(null);
	const seq = ++invoiceSeq;
	invoiceClient.value?.destroy();
	invoiceClient.value = null;
	activeInvoiceId.value = invoiceId;
	void resolveCheckout(invoiceId).then(
		(client) => {
			if (portalUnmounted || invoiceSeq !== seq) {
				client.destroy();
				return;
			}
			invoiceClient.value = client;
		},
		() => {
			if (portalUnmounted || invoiceSeq !== seq) return;
			activeInvoiceId.value = null;
		},
	);
};

const payInvoiceAction = computed(() =>
	invoiceCheckout.value || props.onPayInvoice ? handlePayInvoice : undefined,
);
const paymentOptions = computed(
	() =>
		labels.value.paymentOptions ?? defaultCustomerPortalLabels.paymentOptions,
);
const payableInvoices = computed(() =>
	payInvoiceAction.value
		? portalInvoices.value.filter((invoice) => isInvoicePayable(invoice.status))
		: [],
);
const activeInvoice = computed(() =>
	activeInvoiceId.value
		? portalInvoices.value.find(
				(invoice) => invoice.id === activeInvoiceId.value,
			)
		: undefined,
);
const chargeableSavedMethods = computed(() =>
	portalChargeableSavedMethods(methods.value),
);
const customerNameParts = computed(() =>
	portalCustomerNameParts(portalCustomer.value?.name ?? ""),
);
const balanceLines = computed(() =>
	portalBalanceLines(
		props.client ? clientData.value?.balances : props.balances,
		props.locales,
	),
);
const drawerOpen = computed(
	() => checkoutPlan.value !== undefined || activeInvoiceId.value !== null,
);
const drawerPrice = computed(() =>
	drawerPlan.value
		? portalPlanPrice(drawerPlan.value, interval.value)
		: undefined,
);
const drawerAction = computed(() =>
	portalDrawerAction(
		labels.value,
		portalSubscription.value,
		currentId.value,
		activeInvoiceId.value === null ? drawerPlan.value : undefined,
		drawerPrice.value?.interval,
	),
);

const syncDrawerFocus = () => {
	if (drawerOpen.value) {
		closeRef.value?.focus({ preventScroll: true });
	} else if (returnFocus) {
		returnFocus.focus({ preventScroll: true });
		returnFocus = null;
	}
};
watch(drawerOpen, syncDrawerFocus, { flush: "post" });

onMounted(() => {
	syncDrawerFocus();
});

onBeforeUnmount(() => {
	portalUnmounted = true;
	closeInvoiceCheckout();
});

const openCheckout = (planId: string, event: MouseEvent) => {
	if (event.currentTarget instanceof HTMLElement)
		returnFocus = event.currentTarget;
	setCheckoutPlanId(planId);
};

const nextCharge = computed(() => {
	const subscription = portalSubscription.value;
	if (!subscription) return null;
	return portalNextCharge(subscription, methods.value, labels.value);
});
const period = computed(() => {
	const subscription = portalSubscription.value;
	if (!subscription) return null;
	return nextCharge.value ?? portalPeriodLine(subscription);
});
const canCancel = computed(
	() =>
		canCancelPortalSubscription(portalSubscription.value) &&
		cancelAction.value !== undefined,
);
const canResume = computed(
	() =>
		canResumePortalSubscription(portalSubscription.value) &&
		resumeAction.value !== undefined,
);
const offers = computed(() =>
	props.client && !hasPlans.value && !props.onChangePlan
		? clientData.value?.subscription?.planChanges
		: undefined,
);
const reviewing = ref(false);
const selectedOffer = shallowRef<NonNullable<typeof offers.value>[number]>();
let reviewSession = 0;
watch([() => props.client, () => clientData.value?.subscription?.id], () => {
	reviewSession++;
	reviewing.value = false;
	selectedOffer.value = undefined;
});
const choice = computed(() =>
	offers.value?.find((offer) => offer === selectedOffer.value),
);
async function confirmChange() {
	const session = reviewSession;
	const target = clientData.value?.subscription;
	const client = props.client;
	if (!client || !target || !choice.value || pending.value) return;
	await client.changePlan(target.id, choice.value.priceId);
	if (
		session === reviewSession &&
		props.client === client &&
		target.id === clientData.value?.subscription?.id &&
		!client.getSnapshot().actionError
	)
		reviewing.value = false;
}
const canChangePlan = computed(
	() => hasPlans.value || props.onChangePlan !== undefined,
);
const canAddMethod = computed(
	() =>
		mobileMoneyVisible.value &&
		(props.onAddPaymentMethod !== undefined ||
			props.onUpdatePaymentMethod !== undefined),
);

const changePlan = () => {
	props.onChangePlan?.();
	if (hasPlans.value) setSection("plans");
};

const addPaymentMethod = () => {
	if (props.onAddPaymentMethod) props.onAddPaymentMethod();
	else props.onUpdatePaymentMethod?.();
};

const inlineAddMethod = computed(
	() =>
		props.client !== undefined &&
		props.onAddPaymentMethod === undefined &&
		clientData.value?.phoneConfirmation !== null,
);
const addFormOpen = ref(false);
const addPhone = ref("");
const addError = ref<string | null>(null);
const addButtonRef = ref<{ $el: HTMLElement } | HTMLElement>();
const addInputRef = ref<HTMLInputElement>();
const focusAddButton = () => {
	const target = addButtonRef.value;
	(target instanceof HTMLElement ? target : target?.$el)?.focus();
};
const openAddForm = () => {
	props.client?.dismissMethodConfirmation();
	addPhone.value = "";
	addError.value = null;
	addFormOpen.value = true;
};
const closeAddForm = () => {
	addFormOpen.value = false;
	addError.value = null;
};
const clientKey = ref(0);
watch(
	() => props.client,
	() => {
		clientKey.value++;
		closeInvoiceCheckout();
		closeAddForm();
		addPhone.value = "";
	},
);
const cancelAddForm = async () => {
	closeAddForm();
	await nextTick();
	focusAddButton();
};
const submitAddForm = () => {
	const error = validatePortalPhone(
		addPhone.value,
		CHECKOUT_DEFAULTS.requiredMessage,
		labels.value.phoneInvalid,
	);
	addError.value = error;
	if (error) {
		addInputRef.value?.focus();
		return;
	}
	void props.client?.addPaymentMethod(addPhone.value);
};
watch(methodConfirmation, (next) => {
	if (next) addFormOpen.value = false;
});
watch(
	() => [addFormOpen.value, methodConfirmation.value] as const,
	([open, confirmation]) => {
		if (open && !confirmation) addInputRef.value?.focus();
	},
	{ flush: "post" },
);
const methodStatusText = computed(() => {
	const confirmation = methodConfirmation.value;
	if (!confirmation) return null;
	if (confirmation.status === "not_approved")
		return fill(labels.value.methodNotApproved, { phone: confirmation.phone });
	return confirmation.amount === null
		? fill(labels.value.methodAwaitingApprovalNoAmount, {
				phone: confirmation.phone,
			})
		: fill(labels.value.methodAwaitingApproval, {
				amount: confirmation.amount,
				phone: confirmation.phone,
			});
});

const billingRows = computed(() =>
	portalBillingRows(props.billingDetails, labels.value),
);
const openCount = computed(() =>
	portalOpenInvoiceCount(portalInvoices.value, props.invoiceSummary),
);
const pluralRules = computed(() => new Intl.PluralRules(props.locales));
const filteredInvoices = computed(() =>
	filterPortalInvoices(portalInvoices.value, invoiceFilter.value),
);
const invoiceFilters = computed(() => portalInvoiceFilters(labels.value));

const onKeyDown = (event: KeyboardEvent) => {
	if (event.key === "Escape" && drawerOpen.value) {
		event.stopPropagation();
		closeDrawer();
	}
};
</script>

<template>
	<div
		:key="clientKey"
		data-slot="customer-portal"
		class="senly-customer-portal"
		@keydown="onKeyDown"
	>
		<div class="senly-customer-portal__frame">
			<aside class="senly-customer-portal__sidebar">
				<template v-if="portalStatus === 'ready'">
					<Button
						ref="menuButton"
						class="senly-customer-portal__menu"
						variant="ghost"
						size="icon-sm"
						:aria-label="labels.navigation"
						aria-haspopup="dialog"
						@click="menuOpen = true"
					>
						<MenuIcon />
					</Button>
					<Sheet v-model:open="menuOpen">
						<SheetContent
							side="left"
							:aria-describedby="undefined"
							@close-auto-focus.prevent="restoreMenuFocus"
						>
							<SheetTitle>{{ labels.navigation }}</SheetTitle>
							<PortalNavigation
								:items="nav"
								:label="labels.navigation"
								:active="active.id"
								:customer="portalCustomer"
								@select="selectFromMenu"
							/>
						</SheetContent>
					</Sheet>
				</template>
				<div class="senly-customer-portal__brand">
					<h2 class="senly-customer-portal__title">
						<RenderNode :node="portalTitle" />
					</h2>
					<p v-if="description" class="senly-customer-portal__description">
						<RenderNode :node="description" />
					</p>
				</div>
				<PortalNavigation
					v-if="portalStatus === 'ready'"
					:items="nav"
					:label="labels.navigation"
					:active="active.id"
					:customer="portalCustomer"
					@select="setSection"
				/>
				<div class="senly-customer-portal__sidebar-foot">
					<PortalIdentity
						v-if="portalCustomer && !account && portalStatus === 'ready'"
						:customer="portalCustomer"
					/>
					<p class="senly-customer-portal__powered">
						{{ labels.poweredBy }} <strong>Senly</strong>
					</p>
				</div>
			</aside>

			<div class="senly-customer-portal__main" :inert="drawerOpen">
				<header
					v-if="portalStatus === 'ready'"
					class="senly-customer-portal__pane-header"
				>
					<button
						v-if="active.id !== 'overview'"
						type="button"
						class="senly-customer-portal__back"
						:aria-label="labels.back"
						@click="setSection('overview')"
					>
						<BackIcon />
					</button>
					<h3
						ref="paneTitle"
						tabindex="-1"
						class="senly-customer-portal__pane-title"
					>
						{{ active.label }}
					</h3>
					<label
						v-if="active.id === 'plans' && hasYearlyPricing(plans ?? [])"
						class="senly-customer-portal__annual"
					>
						<Switch
							:model-value="interval === 'yearly'"
							@update:model-value="
								(checked: boolean) =>
									(interval = checked ? 'yearly' : 'monthly')
							"
						/>{{ labels.billedAnnually }}
					</label>
					<Button
						v-if="active.id === 'payment-methods' && canAddMethod"
						size="sm"
						class="senly-customer-portal__add"
						:aria-label="labels.addPaymentMethod"
						@click="addPaymentMethod"
					>
						<PlusIcon /><span class="senly-customer-portal__add-label">{{
							labels.addPaymentMethod
						}}</span>
					</Button>
					<div
						v-if="active.id === 'invoices' && portalInvoices.length > 0"
						role="group"
						:aria-label="labels.invoiceFilter"
						class="senly-customer-portal__filter"
						:data-filter="invoiceFilter"
					>
						<span
							aria-hidden="true"
							class="senly-customer-portal__filter-thumb"
						/>
						<button
							v-for="filter in invoiceFilters"
							:key="filter.id"
							type="button"
							class="senly-customer-portal__filter-item"
							:aria-pressed="filter.id === invoiceFilter"
							@click="invoiceFilter = filter.id"
						>
							{{ filter.label }}
						</button>
					</div>
				</header>
				<p
					v-if="actionError && portalStatus === 'ready'"
					role="alert"
					class="senly-customer-portal__action-error"
				>
					{{ actionError }}
				</p>
				<div
					v-if="portalStatus !== 'ready'"
					class="senly-customer-portal__body"
				>
					<div class="senly-customer-portal__state">
						<p role="status">
							{{
								portalStatus === "loading"
									? labels.portalLoadingMessage
									: portalStatus === "expired"
										? labels.portalExpiredMessage
										: labels.portalLoadErrorMessage
							}}
						</p>
						<Button
							v-if="portalStatus === 'error'"
							variant="outline"
							class="senly-customer-portal__state-retry"
							@click="retry"
						>
							{{ labels.portalRetryLabel }}
						</Button>
					</div>
				</div>
				<ScrollFadeList
					v-else
					:key="active.id"
					class="senly-customer-portal__body"
				>
					<div class="senly-customer-portal__panel" :data-section="active.id">
						<template v-if="active.id === 'overview'">
							<section
								class="senly-customer-portal__hero"
								:aria-labelledby="`${id}-plan`"
							>
								<h4 :id="`${id}-plan`" class="senly-customer-portal__sr-only">
									{{ labels.currentPlan }}
								</h4>
								<div
									v-if="portalSubscription"
									class="senly-customer-portal__hero-main"
								>
									<div class="senly-customer-portal__plan-name-row">
										<span class="senly-customer-portal__plan-name">{{
											portalSubscription.planName
										}}</span>
										<PortalStatusPill
											:tone="
												portalSubscriptionStatus[portalSubscription.status].tone
											"
										>
											{{
												portalSubscriptionStatus[portalSubscription.status]
													.label
											}}
										</PortalStatusPill>
									</div>
									<p class="senly-customer-portal__hero-amount">
										<span class="senly-customer-portal__hero-figure"
											><Money :value="portalSubscription.amount"
										/></span>
										<span class="senly-customer-portal__muted">{{
											portalBillingPeriod(portalSubscription, labels)
										}}</span>
									</p>
									<p v-if="period" class="senly-customer-portal__hero-note">
										{{ period }}
									</p>
								</div>
								<div v-else class="senly-customer-portal__hero-main">
									<span class="senly-customer-portal__plan-name">{{
										labels.noPlan
									}}</span>
									<p class="senly-customer-portal__hero-note">
										{{ labels.noPlanDescription }}
									</p>
								</div>
								<div
									v-if="
										portalSubscription &&
										(canResume || canChangePlan || offers?.length || canCancel)
									"
									class="senly-customer-portal__actions"
								>
									<Button
										v-if="offers?.length"
										size="sm"
										:aria-expanded="reviewing"
										:disabled="!!pending"
										@click="
											reviewing = !reviewing;
											selectedOffer = undefined;
										"
									>
										{{ labels.changePlan }}
									</Button>
									<Button
										v-if="canResume"
										size="sm"
										:disabled="pendingId('resume') !== undefined"
										:aria-busy="pendingId('resume') !== undefined || undefined"
										@click="resumeAction?.()"
									>
										{{ labels.resumePlan }}
									</Button>
									<Button
										v-if="canChangePlan"
										size="sm"
										:variant="canResume ? 'outline' : 'default'"
										@click="changePlan"
									>
										{{ labels.changePlan }}
									</Button>
									<PortalConfirmation
										v-if="canCancel"
										:key="
											clientData?.subscription?.id ??
											portalSubscription.planName
										"
										:disabled="!!pending"
										:busy="pending?.action === 'cancel'"
										:label="labels.cancelPlan"
										:target="portalSubscription.planName"
										:description="
											labels.cancelDescription ??
											defaultCustomerPortalLabels.cancelDescription
										"
										:dismiss="
											labels.keepSubscription ??
											defaultCustomerPortalLabels.keepSubscription
										"
										@confirm="cancelAction?.()"
									/>
								</div>
								<div
									v-else-if="!portalSubscription && canChangePlan"
									class="senly-customer-portal__actions"
								>
									<Button size="sm" @click="changePlan">{{
										labels.choosePlan
									}}</Button>
								</div>
							</section>

							<p
								v-if="
									portalSubscription?.scheduledPlan &&
									!portalSubscription.cancelAtPeriodEnd
								"
								role="status"
								class="senly-customer-portal__note"
							>
								{{
									portalScheduledPlanNote(
										labels,
										portalSubscription.scheduledPlan,
										portalBillingPeriod(portalSubscription, labels),
									)
								}}
							</p>
							<section
								v-if="reviewing && offers?.length && portalSubscription"
								:aria-label="labels.changePlan"
							>
								<template v-if="choice">
									<strong
										>{{ choice.name }} · {{ choice.amount }}
										{{
											portalBillingPeriod(portalSubscription, labels)
										}}</strong
									>
									<p role="status">{{ planChangeTiming(choice, labels) }}</p>
									<div class="senly-customer-portal__actions">
										<Button
											variant="outline"
											:disabled="!!pending"
											@click="selectedOffer = undefined"
											>{{
												labels.planReviewBack ??
												defaultCustomerPortalLabels.planReviewBack
											}}</Button
										>
										<Button :disabled="!!pending" @click="confirmChange">{{
											portalPlanConfirmationLabel(labels, choice.kind)
										}}</Button>
									</div>
								</template>
								<ul v-else class="senly-customer-portal__plans">
									<li
										v-for="offer in offers"
										:key="offer.priceId"
										class="senly-customer-portal__summary-row"
									>
										<span
											><strong>{{ offer.name }}</strong> · {{ offer.amount }}
											{{
												portalBillingPeriod(portalSubscription, labels)
											}}</span
										>
										<Button
											size="sm"
											:aria-label="
												portalPlanActionAriaLabel(
													labels,
													offer.kind,
													offer.name,
												)
											"
											@click="selectedOffer = offer"
										>
											{{ portalPlanActionLabel(labels, offer.kind) }}
										</Button>
									</li>
								</ul>
							</section>

							<dl class="senly-customer-portal__facts">
								<div
									v-if="!nextCharge && mobileMoneyVisible"
									class="senly-customer-portal__fact"
								>
									<dt>{{ labels.paymentMethod }}</dt>
									<template v-if="primaryMethod">
										<dd>{{ portalMethodLabel(primaryMethod) }}</dd>
										<dd
											v-if="primaryMethod.detail"
											class="senly-customer-portal__muted"
										>
											{{ primaryMethod.detail }}
										</dd>
									</template>
									<dd v-else>
										<Button
											v-if="canAddMethod"
											size="sm"
											@click="addPaymentMethod"
										>
											{{ labels.addPaymentMethod }}
										</Button>
										<template v-else>{{ labels.noPaymentMethod }}</template>
									</dd>
								</div>
								<div
									v-if="
										stablecoinLines &&
										portalSubscription?.collection === 'invoice'
									"
									class="senly-customer-portal__fact"
								>
									<dt>{{ labels.paysWith }}</dt>
									<dd>{{ stablecoinLines.assets }}</dd>
									<dd class="senly-customer-portal__muted">
										{{ stablecoinLines.networks }}
									</dd>
								</div>
								<div
									v-if="balanceLines.length > 0"
									class="senly-customer-portal__fact"
								>
									<dt>{{ labels.balances }}</dt>
									<dd v-for="line in balanceLines" :key="line.currency">
										{{ line.formatted }}
									</dd>
								</div>
								<div v-if="upcomingInvoice" class="senly-customer-portal__fact">
									<dt>{{ labels.nextInvoice }}</dt>
									<dd><Money :value="upcomingInvoice.amount" /></dd>
									<dd class="senly-customer-portal__muted">
										{{ upcomingInvoice.date }}
									</dd>
								</div>
							</dl>

							<section
								v-if="upcomingInvoice?.lines?.length"
								class="senly-customer-portal__section"
								:aria-labelledby="`${id}-upcoming`"
							>
								<h4 :id="`${id}-upcoming`" class="senly-customer-portal__label">
									{{ labels.upcomingInvoice }}
								</h4>
								<dl class="senly-customer-portal__lines">
									<div
										v-for="line in upcomingInvoice.lines.slice(
											0,
											CUSTOMER_PORTAL_LIMITS.upcomingLines,
										)"
										:key="line.label"
										class="senly-customer-portal__line"
									>
										<dt>{{ line.label }}</dt>
										<dd><Money :value="line.amount" /></dd>
									</div>
								</dl>
							</section>

							<section
								v-if="portalUsage && portalUsage.length > 0"
								class="senly-customer-portal__section"
								:aria-labelledby="`${id}-usage`"
							>
								<div class="senly-customer-portal__section-head">
									<h4 :id="`${id}-usage`" class="senly-customer-portal__label">
										{{ labels.usageThisPeriod }}
									</h4>
									<Button
										size="sm"
										variant="secondary"
										@click="setSection('usage')"
									>
										{{ labels.viewUsage }}
									</Button>
								</div>
								<ul class="senly-customer-portal__minis">
									<PortalMiniMeter
										v-for="meter in portalUsage.slice(
											0,
											CUSTOMER_PORTAL_LIMITS.overviewMeters,
										)"
										:key="meter.id"
										:meter="meter"
									/>
								</ul>
							</section>

							<PortalSeatsSection
								v-if="seats"
								:seats="seats"
								:labels="labels"
								:on-remove="onRemoveSeat"
							/>

							<section
								class="senly-customer-portal__section"
								:aria-labelledby="`${id}-invoices`"
							>
								<div class="senly-customer-portal__section-head">
									<h4
										:id="`${id}-invoices`"
										class="senly-customer-portal__label"
									>
										{{ labels.recentInvoices }}
									</h4>
									<Button
										v-if="
											portalInvoices.length >
											CUSTOMER_PORTAL_LIMITS.recentInvoices
										"
										size="sm"
										variant="secondary"
										@click="setSection('invoices')"
									>
										{{ labels.viewAll }}
									</Button>
								</div>
								<PortalInvoiceTable
									:invoices="
										portalInvoices.slice(
											0,
											CUSTOMER_PORTAL_LIMITS.recentInvoices,
										)
									"
									:labels="labels"
									:on-view-invoice="viewInvoiceAction"
									:busy-id="pendingId('pay')"
									:on-pay-invoice="payInvoiceAction"
								/>
							</section>
						</template>

						<template v-else-if="active.id === 'plans' && plans && hasPlans">
							<ul class="senly-customer-portal__plans">
								<li
									v-for="plan in plans"
									:key="plan.id"
									class="senly-customer-portal__plan-row"
									:data-current="plan.id === currentId ? '' : undefined"
									:data-highlighted="
										plan.highlighted && plan.id !== currentId ? '' : undefined
									"
								>
									<div class="senly-customer-portal__plan-row-main">
										<div class="senly-customer-portal__plan-row-title">
											<span class="senly-customer-portal__plan-row-name">{{
												plan.name
											}}</span>
											<PortalStatusPill
												v-if="plan.id === currentId"
												tone="success"
											>
												{{ labels.currentPlanBadge }}
											</PortalStatusPill>
											<span
												v-else-if="plan.badge"
												class="senly-customer-portal__plan-row-badge"
												>{{ plan.badge }}</span
											>
										</div>
										<span
											v-if="plan.description"
											class="senly-customer-portal__plan-row-description"
											>{{ plan.description }}</span
										>
									</div>
									<p class="senly-customer-portal__plan-row-price">
										<span class="senly-customer-portal__plan-row-amount"
											><Money :value="portalPlanPrice(plan, interval).amount"
										/></span>
										<span
											v-if="
												showsPricePeriod(portalPlanPrice(plan, interval).amount)
											"
											class="senly-customer-portal__muted"
											>{{
												portalPlanPrice(plan, interval).interval === "yearly"
													? labels.perYear
													: labels.perMonth
											}}</span
										>
									</p>
									<div class="senly-customer-portal__plan-row-action">
										<Button
											v-if="plan.id !== currentId"
											size="sm"
											:variant="
												planAction(plan).kind === 'upgrade' ||
												(planAction(plan).kind === 'subscribe' &&
													plan.highlighted)
													? 'default'
													: 'outline'
											"
											class="senly-customer-portal__plan-row-button"
											:aria-label="
												portalPlanActionAriaLabel(
													labels,
													planAction(plan).kind,
													plan.name,
												)
											"
											@click="openCheckout(plan.id, $event)"
										>
											{{ portalPlanActionLabel(labels, planAction(plan).kind) }}
										</Button>
									</div>
								</li>
							</ul>
							<p v-if="plansNote" class="senly-customer-portal__note">
								<RenderNode :node="plansNote" />
							</p>
							<PortalPlanMatrix
								:plans="plans"
								:current-id="currentId"
								:labels="labels"
							/>
						</template>

						<template v-else-if="active.id === 'payment-methods'">
							<section
								v-if="payableInvoices.length"
								class="senly-customer-portal__section"
								:aria-label="paymentOptions"
							>
								<h4 class="senly-customer-portal__label">
									{{ paymentOptions }}
								</h4>
								<PortalInvoiceTable
									:invoices="payableInvoices"
									:labels="labels"
									:on-view-invoice="viewInvoiceAction"
									:busy-id="pendingId('pay')"
									:on-pay-invoice="payInvoiceAction"
								/>
							</section>
							<section
								v-for="group in methodGroups"
								:key="group.key"
								class="senly-customer-portal__section"
								:aria-label="group.label"
							>
								<h4 class="senly-customer-portal__group-title">
									{{ group.label
									}}<span
										v-if="group.currency"
										class="senly-customer-portal__muted"
										>{{ group.currency }}</span
									>
								</h4>
								<ul class="senly-customer-portal__methods">
									<PortalMethodRow
										v-for="(method, index) in group.methods"
										:key="method.id ?? index"
										:method="method"
										:labels="labels"
										:on-update="onUpdatePaymentMethod"
										:on-make-default="makeDefaultAction"
										:busy-id="pendingId('make_default')"
										:on-remove="onRemovePaymentMethod"
									/>
								</ul>
							</section>
							<div
								v-if="
									mobileMoneyVisible &&
									(inlineAddMethod ||
										(methodGroups.length === 0 &&
											(canAddMethod || payableInvoices.length === 0)))
								"
								class="senly-customer-portal__stack"
							>
								<p
									v-if="methodGroups.length === 0"
									class="senly-customer-portal__empty"
								>
									{{ labels.noPaymentMethod }}
								</p>
								<template v-if="inlineAddMethod">
									<p
										v-if="methodConfirmation?.status === 'awaiting_approval'"
										role="status"
										class="senly-customer-portal__add-method senly-customer-portal__add-method-status"
									>
										{{ methodStatusText }}
									</p>
									<div
										v-else-if="methodConfirmation?.status === 'not_approved'"
										class="senly-customer-portal__add-method"
									>
										<p
											role="status"
											class="senly-customer-portal__add-method-status"
										>
											{{ methodStatusText }}
										</p>
										<div class="senly-customer-portal__method-actions">
											<Button size="sm" @click="openAddForm">
												{{ labels.sendAgainLabel }}
											</Button>
											<Button
												size="sm"
												variant="secondary"
												@click="client?.dismissMethodConfirmation()"
											>
												{{ labels.cancelLabel }}
											</Button>
										</div>
									</div>
									<form
										v-else-if="addFormOpen"
										class="senly-customer-portal__add-method senly-customer-portal__add-method-form"
										novalidate
										@submit.prevent="submitAddForm"
									>
										<p
											v-if="clientData?.phoneConfirmation"
											class="senly-customer-portal__muted"
										>
											{{ clientData.phoneConfirmation.label }} ·
											{{ clientData.phoneConfirmation.amount }}
										</p>
										<label class="senly-customer-portal__label"
											>{{ labels.phoneNumberLabel
											}}<input
												ref="addInputRef"
												v-model="addPhone"
												class="senly-customer-portal__add-method-input"
												type="tel"
												autocomplete="tel"
												inputmode="tel"
												:aria-invalid="addError ? true : undefined"
												:aria-describedby="
													addError ? `${id}-add-phone-error` : undefined
												"
										/></label>
										<p
											v-if="addError"
											:id="`${id}-add-phone-error`"
											class="senly-customer-portal__add-method-error"
										>
											{{ addError }}
										</p>
										<div class="senly-customer-portal__method-actions">
											<Button
												type="submit"
												size="sm"
												:disabled="addingMethod"
												:aria-busy="addingMethod || undefined"
											>
												{{ labels.sendPromptLabel }}
											</Button>
											<Button
												type="button"
												size="sm"
												variant="secondary"
												@click="cancelAddForm"
											>
												{{ labels.cancelLabel }}
											</Button>
										</div>
									</form>
									<div v-else class="senly-customer-portal__add-method">
										<Button ref="addButtonRef" size="sm" @click="openAddForm">
											{{ labels.addNumber }}
										</Button>
									</div>
								</template>
							</div>
							<PortalStablecoinSection
								v-if="stablecoinLines"
								:lines="stablecoinLines"
								:labels="labels"
							/>
							<section
								v-if="billingDetails"
								class="senly-customer-portal__section"
								:aria-labelledby="`${id}-details`"
							>
								<div class="senly-customer-portal__section-head">
									<h4
										:id="`${id}-details`"
										class="senly-customer-portal__label"
									>
										{{ labels.billingDetails }}
									</h4>
									<Button
										v-if="onEditBillingDetails"
										size="sm"
										variant="info"
										:aria-label="
											labels.editBillingDetails + ' ' + labels.billingDetails
										"
										@click="onEditBillingDetails()"
									>
										<PencilIcon />{{ labels.editBillingDetails }}
									</Button>
								</div>
								<dl class="senly-customer-portal__details">
									<template v-for="[label, value] in billingRows" :key="label">
										<div v-if="value" class="senly-customer-portal__detail">
											<dt>{{ label }}</dt>
											<dd>{{ value }}</dd>
										</div>
									</template>
								</dl>
							</section>
						</template>

						<div
							v-else-if="active.id === 'invoices'"
							class="senly-customer-portal__stack"
						>
							<dl v-if="invoiceSummary" class="senly-customer-portal__totals">
								<div class="senly-customer-portal__total">
									<dt class="senly-customer-portal__label">
										{{ labels.paidThisYear }}
									</dt>
									<dd><Money :value="invoiceSummary.paidThisYear" /></dd>
									<dd
										v-if="invoiceSummary.paidCount !== undefined"
										class="senly-customer-portal__total-note"
									>
										{{
											portalCountNote(
												pluralRules,
												invoiceSummary.paidCount,
												labels.paidInvoicesOne,
												labels.paidInvoices,
											)
										}}
									</dd>
								</div>
								<div
									v-if="invoiceSummary.outstanding !== undefined"
									class="senly-customer-portal__total"
								>
									<dt class="senly-customer-portal__label">
										{{ labels.outstanding }}
									</dt>
									<dd :data-tone="openCount > 0 ? 'destructive' : undefined">
										<Money :value="invoiceSummary.outstanding" />
									</dd>
									<dd class="senly-customer-portal__total-note">
										{{
											openCount > 0
												? portalCountNote(
														pluralRules,
														openCount,
														labels.openInvoicesOne,
														labels.openInvoices,
													)
												: labels.noOpenInvoices
										}}
									</dd>
								</div>
								<div
									v-if="upcomingInvoice"
									class="senly-customer-portal__total"
								>
									<dt class="senly-customer-portal__label">
										{{ labels.nextInvoice }}
									</dt>
									<dd><Money :value="upcomingInvoice.amount" /></dd>
									<dd class="senly-customer-portal__total-note">
										{{ upcomingInvoice.date }}
									</dd>
								</div>
							</dl>
							<PortalInvoiceTable
								full
								:invoices="filteredInvoices"
								:labels="labels"
								:on-view-invoice="viewInvoiceAction"
								:busy-id="pendingId('pay')"
								:on-pay-invoice="payInvoiceAction"
							/>
						</div>

						<template v-else-if="active.id === 'usage'">
							<div
								v-if="usagePeriod"
								class="senly-customer-portal__line senly-customer-portal__line--period"
							>
								<span class="senly-customer-portal__label">{{
									labels.billingPeriod
								}}</span>
								<span>{{ usagePeriod }}</span>
							</div>
							<UsageMeters
								:meters="portalUsage ?? []"
								:title="labels.usage"
								:empty-label="labels.noUsage"
								class="senly-customer-portal__usage"
							/>
							<UsageChart
								v-if="usageHistory"
								:title="labels.usageHistory"
								:data="usageHistory.data"
								:series="usageHistory.series"
								class="senly-customer-portal__chart"
							/>
							<div
								v-if="usageCharges !== undefined"
								class="senly-customer-portal__line senly-customer-portal__line--charges"
							>
								<span>{{ labels.usageCharges }}</span>
								<span><Money :value="usageCharges" /></span>
							</div>
							<PortalAlertsSection
								v-if="usageAlerts"
								:alerts="usageAlerts"
								:meters="portalUsage ?? []"
								:email="account?.email ?? portalCustomer?.email"
								:labels="labels"
								:on-add="onAddUsageAlert"
								:on-update="onUpdateUsageAlert"
								:on-delete="onDeleteUsageAlert"
							/>
						</template>

						<PortalAccessView
							v-else-if="active.id === 'access' && access"
							:access="access"
							:labels="labels"
						/>

						<PortalAgentsView
							v-else-if="active.id === 'agents' && agentOrders"
							:orders="agentOrders"
							:labels="labels"
							:format="format"
							:locales="locales"
							:on-approve="onApproveAgentOrder"
							:on-reject="onRejectAgentOrder"
						/>

						<PortalAccountView
							v-else-if="active.id === 'account' && account"
							:account="account"
							:labels="labels"
							:on-save="onSaveAccount"
						/>
					</div>
				</ScrollFadeList>
			</div>
		</div>

		<div
			class="senly-customer-portal__scrim"
			:data-open="drawerOpen || undefined"
			aria-hidden="true"
			@click="closeDrawer"
		/>
		<div
			role="dialog"
			aria-modal="true"
			:aria-labelledby="`${id}-checkout`"
			:class="[
				'senly-customer-portal__drawer',
				activeInvoiceId !== null && 'senly-customer-portal__drawer--checkout',
			]"
			:data-open="drawerOpen || undefined"
			:inert="!drawerOpen"
		>
			<header class="senly-customer-portal__drawer-header">
				<h3 :id="`${id}-checkout`" class="senly-customer-portal__pane-title">
					{{ drawerAction.title }}
				</h3>
				<button
					ref="closeRef"
					type="button"
					class="senly-customer-portal__back"
					:aria-label="labels.closeCheckout"
					@click="closeDrawer"
				>
					<CloseIcon />
				</button>
			</header>
			<div
				v-if="activeInvoiceId !== null"
				class="senly-customer-portal__drawer-checkout"
			>
				<Checkout
					v-if="invoiceClient"
					:merchant="{
						name:
							typeof portalTitle === 'string'
								? portalTitle
								: CUSTOMER_PORTAL_DEFAULTS.title,
					}"
					:product="{
						name: activeInvoice ? activeInvoice.number : labels.checkout,
					}"
					:price="activeInvoice?.amount ?? ''"
					:total="activeInvoice?.amount ?? ''"
					:client="invoiceClient"
					:saved-methods="chargeableSavedMethods"
					:default-email="billingDetails?.email ?? portalCustomer?.email ?? ''"
					:default-first-name="customerNameParts.firstName"
					:default-last-name="customerNameParts.lastName"
					:default-phone-number="billingDetails?.phone ?? ''"
					:locales="locales"
					:wallets="wallets"
					:check-wallet-balance="checkWalletBalance"
					:funding-links="fundingLinks"
					@continue="closeDrawer"
				/>
			</div>
			<div
				v-else-if="drawerPlan && drawerPrice"
				class="senly-customer-portal__drawer-body"
			>
				<dl class="senly-customer-portal__summary">
					<div
						class="senly-customer-portal__summary-row senly-customer-portal__summary-row--plan"
					>
						<dt>{{ portalCheckoutPlanLabel(drawerPlan.name) }}</dt>
						<dd>
							<span class="senly-customer-portal__summary-amount"
								><Money :value="drawerPrice.amount"
							/></span>
							<span
								v-if="showsPricePeriod(drawerPrice.amount)"
								class="senly-customer-portal__muted"
								>{{
									drawerPrice.interval === "yearly"
										? labels.perYear
										: labels.perMonth
								}}</span
							>
						</dd>
					</div>
					<div class="senly-customer-portal__summary-row">
						<dt>{{ labels.subtotal }}</dt>
						<dd><Money :value="drawerPrice.amount" /></dd>
					</div>
					<div
						class="senly-customer-portal__summary-row senly-customer-portal__summary-row--total"
					>
						<dt>{{ labels.totalDueToday }}</dt>
						<dd><Money :value="drawerPrice.amount" /></dd>
					</div>
				</dl>
				<p v-if="drawerAction.note" class="senly-customer-portal__note">
					{{ drawerAction.note }}
				</p>
				<div v-if="primaryMethod" class="senly-customer-portal__pay-with-group">
					<span class="senly-customer-portal__label">{{ labels.payWith }}</span>
					<div class="senly-customer-portal__pay-with">
						<PortalMethodSummary :method="primaryMethod" />
					</div>
				</div>
				<Button
					class="senly-customer-portal__subscribe"
					@click="onSubscribe?.(drawerPlan.id, drawerPrice.interval)"
				>
					{{ drawerAction.label }}
				</Button>
			</div>
		</div>
	</div>
</template>

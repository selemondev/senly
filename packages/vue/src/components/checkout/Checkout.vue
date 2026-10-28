<script setup lang="ts">
import {
	CHECKOUT_DEFAULTS,
	CHECKOUT_RECEIPT_DELAY_MS,
	CHECKOUT_RECEIPT_EXIT_MS,
	type CheckoutFieldErrors,
	checkoutApproveText,
	checkoutDiscountRowIndex,
	checkoutPayment,
	checkoutPayPhase,
	checkoutTermsText,
	defaultCheckoutPaymentMethods,
	fill,
	hasCheckoutFieldErrors,
	NO_CHECKOUT_FIELD_ERRORS,
	selectCheckoutOption,
	validateCheckoutFields,
} from "@senly/billing-core";
import type { AcceptableValue } from "reka-ui";
import { SelectRoot } from "reka-ui";
import type { VNodeChild } from "vue";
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
import SelectContent from "../../ui/SelectContent.vue";
import SelectItem from "../../ui/SelectItem.vue";
import SelectTrigger from "../../ui/SelectTrigger.vue";
import SelectValue from "../../ui/SelectValue.vue";
import AnimatedNumber from "../portal/AnimatedNumber.vue";
import CheckoutField from "./CheckoutField.vue";
import { resyncInput, useControllable } from "./controllable";
import {
	BackIcon,
	CheckIcon,
	CloseIcon,
	InfoIcon,
	PhoneIcon,
	progressIcons,
	TagIcon,
} from "./icons";
import { defaultNetworks } from "./NetworkLogos";
import NetworkOption from "./NetworkOption";
import type {
	CheckoutNetwork,
	CheckoutPayment,
	CheckoutPaymentMethod,
	CheckoutProps,
} from "./types";

const props = withDefaults(defineProps<CheckoutProps>(), {
	onBack: undefined,
	backLabel: CHECKOUT_DEFAULTS.backLabel,
	mode: "payment",
	priceNote: undefined,
	items: () => [],
	summary: () => [],
	features: () => [],
	discount: undefined,
	onApplyDiscount: undefined,
	onRemoveDiscount: undefined,
	discountStatus: "idle",
	discountError: undefined,
	defaultDiscountCode: "",
	discountAppliedMessage: CHECKOUT_DEFAULTS.discountAppliedMessage,
	discountRemovedMessage: CHECKOUT_DEFAULTS.discountRemovedMessage,
	discountLabel: CHECKOUT_DEFAULTS.discountLabel,
	discountRowLabel: CHECKOUT_DEFAULTS.discountRowLabel,
	discountPlaceholder: CHECKOUT_DEFAULTS.discountPlaceholder,
	applyLabel: CHECKOUT_DEFAULTS.applyLabel,
	notice: undefined,
	status: "idle",
	defaultEmail: "",
	emailLabel: CHECKOUT_DEFAULTS.emailLabel,
	emailPlaceholder: CHECKOUT_DEFAULTS.emailPlaceholder,
	defaultFirstName: "",
	firstNameLabel: CHECKOUT_DEFAULTS.firstNameLabel,
	defaultLastName: "",
	lastNameLabel: CHECKOUT_DEFAULTS.lastNameLabel,
	defaultPhoneNumber: "",
	phoneLabel: CHECKOUT_DEFAULTS.phoneLabel,
	phonePlaceholder: CHECKOUT_DEFAULTS.phonePlaceholder,
	paymentMethods: undefined,
	defaultPaymentMethod: "",
	defaultNetwork: "",
	networkLabel: CHECKOUT_DEFAULTS.networkLabel,
	allowBusiness: false,
	businessLabel: CHECKOUT_DEFAULTS.businessLabel,
	payLabel: undefined,
	processingLabel: undefined,
	pendingLabel: CHECKOUT_DEFAULTS.pendingLabel,
	paidLabel: CHECKOUT_DEFAULTS.paidLabel,
	error: undefined,
	retryLabel: CHECKOUT_DEFAULTS.retryLabel,
	onRetry: undefined,
	successTitle: undefined,
	successDescription: undefined,
	amountPaidLabel: CHECKOUT_DEFAULTS.amountPaidLabel,
	paymentMethodLabel: undefined,
	reference: undefined,
	continueLabel: CHECKOUT_DEFAULTS.continueLabel,
	emailRequiredMessage: CHECKOUT_DEFAULTS.emailRequiredMessage,
	emailInvalidMessage: CHECKOUT_DEFAULTS.emailInvalidMessage,
	firstNameRequiredMessage: CHECKOUT_DEFAULTS.firstNameRequiredMessage,
	lastNameRequiredMessage: CHECKOUT_DEFAULTS.lastNameRequiredMessage,
	requiredMessage: CHECKOUT_DEFAULTS.requiredMessage,
	invalidMessage: CHECKOUT_DEFAULTS.invalidMessage,
	kenyanPhoneMessage: CHECKOUT_DEFAULTS.kenyanPhoneMessage,
	terms: undefined,
	footer: undefined,
	contactHeading: CHECKOUT_DEFAULTS.contactHeading,
	paymentHeading: CHECKOUT_DEFAULTS.paymentHeading,
	format: undefined,
	locales: undefined,
	discountOpen: undefined,
});

const emit = defineEmits<{
	pay: [payment: CheckoutPayment];
	continue: [];
	"update:email": [email: string];
	"email-change": [email: string];
	"update:firstName": [firstName: string];
	"first-name-change": [firstName: string];
	"update:lastName": [lastName: string];
	"last-name-change": [lastName: string];
	"update:phoneNumber": [phoneNumber: string];
	"phone-number-change": [phoneNumber: string];
	"update:paymentMethod": [id: string];
	"payment-method-change": [id: string];
	"update:network": [id: string];
	"network-change": [id: string];
	"update:discountCode": [code: string];
	"discount-code-change": [code: string];
	"update:discountOpen": [open: boolean];
	"discount-open-change": [open: boolean];
}>();

function Money(moneyProps: { value: VNodeChild }) {
	return typeof moneyProps.value === "number"
		? h(AnimatedNumber, {
				value: moneyProps.value,
				format: props.format,
				locales: props.locales,
			})
		: h(RenderNode, { node: moneyProps.value });
}
Money.props = ["value"];

const PayIcon = progressIcons("senly-checkout__pay");

const id = useId();
const titleId = `${id}-title`;
const statusId = `${id}-status`;
const discountId = `${id}-discount`;
const discountPanelId = `${id}-discount-panel`;
const discountErrorId = `${id}-discount-error`;
const networkLabelId = `${id}-network-label`;
const networkTriggerId = `${id}-network`;
const discountInputRef = ref<HTMLInputElement | null>(null);
const discountToggleRef = ref<HTMLButtonElement | null>(null);
const discountRemoveRef = ref<HTMLButtonElement | null>(null);
const discountFormRef = ref<HTMLDivElement | null>(null);
const discountBlockRef = ref<HTMLDivElement | null>(null);
const discountPanelRef = ref<HTMLDivElement | null>(null);
const successTitleRef = ref<HTMLHeadingElement | null>(null);
const formRef = ref<HTMLFormElement | null>(null);

const emailValue = useControllable(
	() => props.email,
	props.defaultEmail,
	(next) => {
		emit("update:email", next);
		emit("email-change", next);
	},
);
const firstNameValue = useControllable(
	() => props.firstName,
	props.defaultFirstName,
	(next) => {
		emit("update:firstName", next);
		emit("first-name-change", next);
	},
);
const lastNameValue = useControllable(
	() => props.lastName,
	props.defaultLastName,
	(next) => {
		emit("update:lastName", next);
		emit("last-name-change", next);
	},
);
const phone = useControllable(
	() => props.phoneNumber,
	props.defaultPhoneNumber,
	(next) => {
		emit("update:phoneNumber", next);
		emit("phone-number-change", next);
	},
);
const fallbackMethods = defaultCheckoutPaymentMethods(defaultNetworks());
const methods = computed<CheckoutPaymentMethod[]>(() =>
	props.paymentMethods?.length ? props.paymentMethods : fallbackMethods,
);
const methodId = useControllable(
	() => props.paymentMethod,
	props.defaultPaymentMethod,
	(next) => {
		emit("update:paymentMethod", next);
		emit("payment-method-change", next);
	},
);
const selectedMethod = computed(() =>
	selectCheckoutOption(methods.value, methodId.value)!,
);
const networks = computed<CheckoutNetwork[]>(
	() => selectedMethod.value.networks ?? [],
);
const networkId = useControllable(
	() => props.network,
	props.defaultNetwork,
	(next) => {
		emit("update:network", next);
		emit("network-change", next);
	},
);
const selectedNetwork = computed(() =>
	selectCheckoutOption(networks.value, networkId.value),
);
const business = ref(false);
// What "Paid with" shows, taken at submit so a later network change or a mount at "succeeded" can't misreport it.
const paidWith = shallowRef<VNodeChild>(null);
const errors = ref<CheckoutFieldErrors>(NO_CHECKOUT_FIELD_ERRORS);
// React notifies every open/close request, even a repeated one.
const discountOpenValue = useControllable(
	() => props.discountOpen,
	false,
	(next) => {
		emit("update:discountOpen", next);
		emit("discount-open-change", next);
	},
	{ notifyUnchanged: true },
);
const discountCodeValue = useControllable(
	() => props.discountCode,
	props.defaultDiscountCode,
	(next) => {
		emit("update:discountCode", next);
		emit("discount-code-change", next);
	},
);
// Keeps the last applied code and error so their rows can collapse after they clear.
const shownDiscount = shallowRef(props.discount);
const shownError = shallowRef<VNodeChild>(props.discountError);
const failed = computed(() => props.status === "failed");
// An invalid submit is a new attempt the host never hears about, so the form hides the last failure itself.
const failureDismissed = ref(false);
watch(failed, () => {
	failureDismissed.value = false;
});
const showFailure = computed(() => failed.value && !failureDismissed.value);
const failureText = computed(
	() => props.error ?? CHECKOUT_DEFAULTS.failureMessage,
);
// Keeps the last failure so its row can collapse on retry instead of snapping shut.
const shownFailure = shallowRef<VNodeChild>(failureText.value);
watch([failed, failureText], () => {
	if (failed.value) shownFailure.value = failureText.value;
});
const announcement = ref("");
const typing = ref(false);
let hadDiscount = Boolean(props.discount);
// Tracked from focus events because the row holding focus turns inert in the same render that applies or removes the code.
let focusInDiscount = false;
const visibleDiscount = computed(() => props.discount ?? shownDiscount.value);

watch(
	() => props.discount,
	(discount) => {
		if (discount) shownDiscount.value = discount;
	},
);

// Runs on the code appearing or clearing, not on every new discount object. Post-render, so focus moves
// to the row that just opened before the browser drops it from the row that went inert.
watch(
	() => props.discount?.code,
	(appliedCode) => {
		const applied = appliedCode !== undefined;
		if (applied === hadDiscount) return;
		hadDiscount = applied;
		announcement.value = applied
			? props.discountAppliedMessage
			: props.discountRemovedMessage;
		const active = document.activeElement;
		const focusWasInside =
			focusInDiscount &&
			(active === null ||
				active === document.body ||
				discountBlockRef.value?.contains(active) === true);
		// Focus moves before the code clears so the panel's focusout still sees a code and does not
		// report the close a second time.
		if (focusWasInside)
			(applied ? discountRemoveRef : discountToggleRef).value?.focus();
		if (applied) {
			discountOpenValue.value = false;
			discountCodeValue.value = "";
		}
	},
	{ flush: "post" },
);

function showDiscountError() {
	if (!props.discountError) return;
	shownError.value = props.discountError;
	const form = discountFormRef.value;
	if (!form || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
	form.animate(
		[
			{ transform: "translateX(0)" },
			{ transform: "translateX(-4px)" },
			{ transform: "translateX(4px)" },
			{ transform: "translateX(-2px)" },
			{ transform: "translateX(0)" },
		],
		{ duration: 360, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
	);
}
watch(() => props.discountError, showDiscountError, { flush: "post" });

let typingTimer: ReturnType<typeof setTimeout> | undefined;
// A code that changes while the input is unfocused (filled by the host) gets a drawn caret so the typing reads.
function updateTyping() {
	clearTimeout(typingTimer);
	if (
		!discountCodeValue.value ||
		document.activeElement === discountInputRef.value
	) {
		typing.value = false;
		return;
	}
	typing.value = true;
	typingTimer = setTimeout(() => {
		typing.value = false;
	}, 1200);
}
watch(discountCodeValue, updateTyping, { flush: "post" });

function onPointer(event: PointerEvent) {
	const block = discountBlockRef.value;
	if (!(event.target instanceof Node && block?.contains(event.target)))
		focusInDiscount = false;
}

const processing = computed(() => props.status === "processing");
const succeeded = computed(() => props.status === "succeeded");
const phase = computed(() => checkoutPayPhase(props.status));
const receipt = ref(succeeded.value);
let receiptTimer: ReturnType<typeof setTimeout> | undefined;
function updateReceipt() {
	clearTimeout(receiptTimer);
	if (!succeeded.value) {
		receipt.value = false;
		return;
	}
	receiptTimer = setTimeout(() => {
		receipt.value = true;
	}, CHECKOUT_RECEIPT_DELAY_MS);
}
watch(succeeded, updateReceipt);
// The receipt stays mounted while it fades out, so the form fades in over it rather than over an empty pane.
const receiptMounted = ref(receipt.value);
let receiptExitTimer: ReturnType<typeof setTimeout> | undefined;
let payFocused = false;
watch(receipt, (shown) => {
	clearTimeout(receiptExitTimer);
	if (shown) {
		receiptMounted.value = true;
		return;
	}
	receiptExitTimer = setTimeout(() => {
		receiptMounted.value = false;
	}, CHECKOUT_RECEIPT_EXIT_MS);
});
// The form goes inert as the receipt shows; a keyboard user on Pay lands on the receipt heading instead of <body>.
watch(
	receipt,
	(shown) => {
		if (shown && payFocused) {
			payFocused = false;
			successTitleRef.value?.focus();
		}
	},
	{ flush: "post" },
);

onMounted(() => {
	document.addEventListener("pointerdown", onPointer, true);
	showDiscountError();
	updateTyping();
	updateReceipt();
});

onBeforeUnmount(() => {
	document.removeEventListener("pointerdown", onPointer, true);
	clearTimeout(typingTimer);
	clearTimeout(receiptTimer);
	clearTimeout(receiptExitTimer);
});

const applying = computed(() => props.discountStatus === "applying");
const revealOpen = computed(() => discountOpenValue.value && !props.discount);
const showAddDiscount = computed(() => !revealOpen.value && !props.discount);
// Once the payment starts, the summary is a record: the discount controls fade out and stop taking input.
const discountLocked = computed(
	() => processing.value || succeeded.value || receipt.value,
);
const methodLocked = computed(() => processing.value || succeeded.value);
const subscription = computed(() => props.mode === "subscription");
const payText = computed(
	() =>
		props.payLabel ??
		(subscription.value
			? CHECKOUT_DEFAULTS.subscribeLabel
			: CHECKOUT_DEFAULTS.payLabel),
);
const approveText = computed(
	() => props.processingLabel ?? checkoutApproveText(phone.value),
);
const termsText = computed(
	() => props.terms ?? checkoutTermsText(props.mode, props.merchant.name),
);
const successText = computed(
	() =>
		props.successTitle ??
		(subscription.value
			? CHECKOUT_DEFAULTS.subscriptionSuccessTitle
			: CHECKOUT_DEFAULTS.paymentSuccessTitle),
);

function handleSubmit(event: Event) {
	event.preventDefault();
	if (processing.value || succeeded.value) return;
	const values = {
		email: emailValue.value,
		firstName: firstNameValue.value,
		lastName: lastNameValue.value,
		phoneNumber: phone.value,
	};
	const next = validateCheckoutFields(
		values,
		{
			emailRequiredMessage: props.emailRequiredMessage,
			emailInvalidMessage: props.emailInvalidMessage,
			firstNameRequiredMessage: props.firstNameRequiredMessage,
			lastNameRequiredMessage: props.lastNameRequiredMessage,
			requiredMessage: props.requiredMessage,
			invalidMessage: props.invalidMessage,
			kenyanPhoneMessage: props.kenyanPhoneMessage,
		},
		selectedMethod.value.kind,
		selectedNetwork.value?.id ?? null,
	);
	const invalid = hasCheckoutFieldErrors(next);
	errors.value = next;
	failureDismissed.value = invalid;
	if (invalid) {
		void nextTick(() =>
			formRef.value
				?.querySelector<HTMLInputElement>(
					'.senly-checkout__input[aria-invalid="true"]',
				)
				?.focus(),
		);
		return;
	}
	emit(
		"pay",
		checkoutPayment(values, {
			business: business.value,
			paymentMethod: selectedMethod.value.id,
			network: selectedNetwork.value?.id ?? null,
		}),
	);
	paidWith.value = selectedNetwork.value?.label ?? selectedMethod.value.label;
}

function retry() {
	errors.value = NO_CHECKOUT_FIELD_ERRORS;
	props.onRetry?.();
}

function applyDiscount() {
	const code = discountCodeValue.value.trim();
	if (!code || applying.value) return;
	props.onApplyDiscount?.(code);
}

function openDiscount() {
	discountOpenValue.value = true;
	requestAnimationFrame(() => discountInputRef.value?.focus());
}

function closeDiscount() {
	discountOpenValue.value = false;
	requestAnimationFrame(() => discountToggleRef.value?.focus());
}

function onDiscountInput(event: Event) {
	if (!(event.target instanceof HTMLInputElement)) return;
	discountCodeValue.value = event.target.value;
	void resyncInput(event.target, () => discountCodeValue.value);
}

async function selectMethod(event: Event, id: string) {
	methodId.value = id;
	await nextTick();
	// A controlled method the parent did not change stays selected; the browser already moved the check.
	const group =
		event.target instanceof HTMLInputElement ? event.target.form : null;
	for (const radio of group?.querySelectorAll<HTMLInputElement>(
		".senly-checkout__method-radio",
	) ?? [])
		radio.checked = radio.value === selectedMethod.value.id;
}

function onDiscountKeydown(event: KeyboardEvent) {
	if (event.key === "Enter") {
		event.preventDefault();
		applyDiscount();
	}
	if (event.key === "Escape") closeDiscount();
}

function onDiscountBlockFocusIn() {
	focusInDiscount = true;
}

function onDiscountBlockFocusOut(event: FocusEvent) {
	const next = event.relatedTarget;
	if (next instanceof Node && !discountBlockRef.value?.contains(next))
		focusInDiscount = false;
}

function onDiscountPanelFocusOut(event: FocusEvent) {
	const next = event.relatedTarget;
	if (
		!discountCodeValue.value.trim() &&
		!(next instanceof Node && discountPanelRef.value?.contains(next))
	)
		discountOpenValue.value = false;
}

function updateField(key: keyof CheckoutFieldErrors, value: string) {
	if (key === "email") emailValue.value = value;
	else if (key === "firstName") firstNameValue.value = value;
	else if (key === "lastName") lastNameValue.value = value;
	else phone.value = value;
	if (errors.value[key]) errors.value = { ...errors.value, [key]: null };
}

function methodIcon(method: CheckoutPaymentMethod): VNodeChild {
	return method.icon ?? (method.kind === "mobile-money" ? h(PhoneIcon) : null);
}

function methodLogos(method: CheckoutPaymentMethod) {
	return method.networks?.filter((option) => option.logo) ?? [];
}

function networkById(value: AcceptableValue | AcceptableValue[] | undefined) {
	return networks.value.find((item) => item.id === value);
}

function onNetworkSelect(next: AcceptableValue) {
	if (next) networkId.value = String(next);
}

const hasDiscount = computed(() =>
	Boolean(props.onApplyDiscount || props.discount),
);
const discountAt = computed(() => checkoutDiscountRowIndex(props.summary));
const rowsBefore = computed(() => props.summary.slice(0, discountAt.value));
const rowsAfter = computed(() => props.summary.slice(discountAt.value));
const hasThumbs = computed(() => props.items.some((item) => item.image));

function onPayFocus() {
	payFocused = true;
}

function onPayBlur(event: FocusEvent) {
	if (event.relatedTarget) payFocused = false;
}
</script>

<template>
	<section
		class="senly-checkout"
		:data-status="status"
		:aria-labelledby="titleId"
	>
		<div class="senly-checkout__layout">
			<div class="senly-checkout__order">
				<header class="senly-checkout__merchant">
					<button
						v-if="onBack"
						type="button"
						class="senly-checkout__back"
						:aria-label="backLabel"
						@click="onBack"
					>
						<BackIcon />
					</button>
					<span v-if="merchant.logo" class="senly-checkout__logo">
						<RenderNode :node="merchant.logo" />
					</span>
					<span class="senly-checkout__merchant-name" :title="merchant.name">{{
						merchant.name
					}}</span>
				</header>

				<div
					class="senly-checkout__summary"
					:data-thumbs="hasThumbs ? '' : undefined"
				>
					<div class="senly-checkout__headline">
						<h2 :id="titleId" class="senly-checkout__title">
							<template v-if="subscription"
								>Subscribe to <RenderNode :node="product.name"
							/></template>
							<RenderNode v-else :node="product.name" />
						</h2>
						<p class="senly-checkout__price">
							<span class="senly-checkout__price-value">
								<Money :value="price" />
							</span>
							<span v-if="priceNote" class="senly-checkout__price-note">
								<RenderNode :node="priceNote" />
							</span>
						</p>
						<p v-if="product.description" class="senly-checkout__description">
							<RenderNode :node="product.description" />
						</p>
					</div>

					<ul v-if="items.length > 0" class="senly-checkout__items">
						<li
							v-for="(item, index) in items"
							:key="index"
							class="senly-checkout__item"
						>
							<span v-if="item.image" class="senly-checkout__thumb">
								<RenderNode :node="item.image" />
							</span>
							<div class="senly-checkout__item-body">
								<span class="senly-checkout__item-name">
									<RenderNode :node="item.name" />
								</span>
								<span
									v-if="item.description || item.quantity"
									class="senly-checkout__item-meta"
									><RenderNode :node="item.description" /><template
										v-if="item.description && item.quantity"
										>{{ " · " }}</template
									><template v-if="item.quantity">{{
										fill(CHECKOUT_DEFAULTS.quantityLabel, {
											quantity: item.quantity,
										})
									}}</template></span
								>
							</div>
							<span class="senly-checkout__item-amount">
								<Money :value="item.amount" />
							</span>
						</li>
					</ul>

					<div
						v-if="summary.length > 0 || hasDiscount"
						class="senly-checkout__totals"
					>
						<dl v-if="rowsBefore.length > 0" class="senly-checkout__rows">
							<div
								v-for="(row, index) in rowsBefore"
								:key="index"
								class="senly-checkout__row"
								:data-emphasis="row.emphasis ? '' : undefined"
							>
								<dt><RenderNode :node="row.label" /></dt>
								<dd><Money :value="row.value" /></dd>
							</div>
						</dl>
						<!-- Add, input and applied are stacked rows that open and close together on one curve, so the block's height interpolates between them instead of jumping. -->
						<div
							v-if="hasDiscount"
							ref="discountBlockRef"
							class="senly-checkout__discount"
							:data-locked="discountLocked ? '' : undefined"
							@focusin="onDiscountBlockFocusIn"
							@focusout="onDiscountBlockFocusOut"
						>
							<p
								class="senly-checkout__sr-only"
								role="status"
								aria-live="polite"
							>
								{{ announcement }}
							</p>
							<div
								v-if="onApplyDiscount"
								class="senly-checkout__collapse"
								:data-open="showAddDiscount ? '' : undefined"
								:inert="!showAddDiscount || discountLocked"
							>
								<div class="senly-checkout__collapse-inner">
									<div class="senly-checkout__discount-row">
										<button
											ref="discountToggleRef"
											type="button"
											class="senly-checkout__pill senly-checkout__discount-toggle"
											:aria-expanded="revealOpen"
											:aria-controls="discountPanelId"
											@click="openDiscount"
										>
											<TagIcon />
											<RenderNode :node="discountLabel" />
										</button>
									</div>
								</div>
							</div>
							<div
								v-if="onApplyDiscount"
								:id="discountPanelId"
								ref="discountPanelRef"
								class="senly-checkout__collapse"
								:data-open="revealOpen ? '' : undefined"
								:inert="!revealOpen || discountLocked"
								@focusout="onDiscountPanelFocusOut"
							>
								<div class="senly-checkout__collapse-inner">
									<div
										ref="discountFormRef"
										class="senly-checkout__discount-form"
									>
										<div class="senly-checkout__discount-field">
											<label :for="discountId" class="senly-checkout__sr-only">
												{{ discountPlaceholder }}
											</label>
											<input
												:id="discountId"
												ref="discountInputRef"
												class="senly-checkout__input senly-checkout__input--discount"
												:placeholder="discountPlaceholder"
												:value="discountCodeValue"
												:readonly="applying"
												autocomplete="off"
												:spellcheck="false"
												:aria-invalid="discountError ? true : undefined"
												:aria-describedby="
													discountError ? discountErrorId : undefined
												"
												@input="onDiscountInput"
												@keydown="onDiscountKeydown"
											/>
											<span
												class="senly-checkout__ghost"
												:data-on="typing && !applying ? '' : undefined"
												aria-hidden="true"
											>
												<span class="senly-checkout__ghost-text">{{
													discountCodeValue
												}}</span>
												<span class="senly-checkout__caret" />
											</span>
										</div>
										<button
											type="button"
											class="senly-checkout__apply"
											:data-busy="applying ? '' : undefined"
											:aria-busy="applying || undefined"
											:disabled="!discountCodeValue.trim() && !applying"
											@click="applyDiscount"
										>
											<span
												class="senly-checkout__swap senly-checkout__swap--label"
											>
												<RenderNode :node="applyLabel" />
											</span>
											<span
												class="senly-checkout__swap senly-checkout__swap--busy"
												aria-hidden="true"
											>
												<span class="senly-checkout__spinner" />
											</span>
										</button>
									</div>
									<p class="senly-checkout__sr-only" role="alert">
										<RenderNode :node="discountError" />
									</p>
									<div
										class="senly-checkout__collapse"
										:data-open="discountError ? '' : undefined"
									>
										<div class="senly-checkout__collapse-inner">
											<p
												:id="discountErrorId"
												class="senly-checkout__discount-error"
												aria-hidden="true"
											>
												<RenderNode :node="discountError ?? shownError" />
											</p>
										</div>
									</div>
								</div>
							</div>
							<div
								v-if="onApplyDiscount || visibleDiscount"
								class="senly-checkout__collapse"
								:data-open="discount ? '' : undefined"
								:inert="!discount"
								:aria-hidden="discount ? undefined : true"
							>
								<div class="senly-checkout__collapse-inner">
									<div class="senly-checkout__discount-row">
										<div
											class="senly-checkout__discount-code"
											:inert="discountLocked"
										>
											<span class="senly-checkout__pill senly-checkout__chip">
												<TagIcon />
												<span class="senly-checkout__sr-only"
													><RenderNode :node="discountRowLabel" />{{
														" "
													}}</span
												>
												<span
													class="senly-checkout__chip-code"
													translate="no"
													:title="visibleDiscount?.code"
													>{{ visibleDiscount?.code }}</span
												>
												<button
													v-if="onRemoveDiscount"
													ref="discountRemoveRef"
													type="button"
													class="senly-checkout__chip-remove"
													:aria-label="
														fill(CHECKOUT_DEFAULTS.removeDiscountLabel, {
															code: visibleDiscount?.code ?? '',
														})
													"
													@click="onRemoveDiscount()"
												>
													<CloseIcon />
												</button>
											</span>
											<span
												v-if="visibleDiscount?.label"
												class="senly-checkout__discount-label"
											>
												<RenderNode :node="visibleDiscount.label" />
											</span>
										</div>
										<span class="senly-checkout__discount-amount">
											<Money
												v-if="visibleDiscount"
												:value="visibleDiscount.amount"
											/>
										</span>
									</div>
								</div>
							</div>
						</div>
						<dl v-if="rowsAfter.length > 0" class="senly-checkout__rows">
							<div
								v-for="(row, index) in rowsAfter"
								:key="index"
								class="senly-checkout__row"
								:data-emphasis="row.emphasis ? '' : undefined"
							>
								<dt><RenderNode :node="row.label" /></dt>
								<dd><Money :value="row.value" /></dd>
							</div>
						</dl>
					</div>

					<ul v-if="features.length > 0" class="senly-checkout__features">
						<li v-for="(feature, index) in features" :key="index">
							<CheckIcon />
							<span><RenderNode :node="feature" /></span>
						</li>
					</ul>
				</div>
			</div>

			<div class="senly-checkout__main">
				<div class="senly-checkout__pane">
					<form
						ref="formRef"
						class="senly-checkout__form"
						novalidate
						:data-hidden="receipt ? '' : undefined"
						:inert="receipt"
						:aria-hidden="receipt ? true : undefined"
						@submit="handleSubmit"
					>
						<div v-if="notice" class="senly-checkout__notice">
							<InfoIcon />
							<div class="senly-checkout__notice-body">
								<p class="senly-checkout__notice-title">
									<RenderNode :node="notice.title" />
								</p>
								<p
									v-if="notice.description"
									class="senly-checkout__notice-text"
								>
									<RenderNode :node="notice.description" />
								</p>
								<a
									v-if="notice.action"
									class="senly-checkout__link"
									:href="notice.action.href"
								>
									<RenderNode :node="notice.action.label" />
								</a>
							</div>
						</div>

						<fieldset class="senly-checkout__section">
							<legend class="senly-checkout__heading">
								<RenderNode :node="contactHeading" />
							</legend>
							<CheckoutField
								:input-id="`${id}-email`"
								:label="emailLabel"
								:value="emailValue"
								type="email"
								input-mode="email"
								auto-complete="email"
								:placeholder="emailPlaceholder"
								:disabled="processing"
								:message="errors.email"
								@input="updateField('email', $event)"
							/>
							<CheckoutField
								:input-id="`${id}-firstName`"
								:label="firstNameLabel"
								:value="firstNameValue"
								auto-complete="given-name"
								:disabled="processing"
								:message="errors.firstName"
								@input="updateField('firstName', $event)"
							/>
							<CheckoutField
								:input-id="`${id}-lastName`"
								:label="lastNameLabel"
								:value="lastNameValue"
								auto-complete="family-name"
								:disabled="processing"
								:message="errors.lastName"
								@input="updateField('lastName', $event)"
							/>
						</fieldset>

						<fieldset class="senly-checkout__section">
							<legend class="senly-checkout__heading">
								<RenderNode :node="paymentHeading" />
							</legend>
							<div class="senly-checkout__methods">
								<div
									v-for="method in methods"
									:key="method.id"
									class="senly-checkout__method"
									:data-selected="
										method.id === selectedMethod.id ? '' : undefined
									"
								>
									<label class="senly-checkout__method-header">
										<input
											type="radio"
											class="senly-checkout__method-radio"
											:name="`${id}-method`"
											:value="method.id"
											:checked="method.id === selectedMethod.id"
											:disabled="methodLocked"
											@change="selectMethod($event, method.id)"
										/>
										<span
											v-if="methodIcon(method)"
											class="senly-checkout__method-icon"
										>
											<RenderNode :node="methodIcon(method)" />
										</span>
										<span class="senly-checkout__method-label">
											<RenderNode :node="method.label" />
										</span>
										<span
											v-if="methodLogos(method).length > 0"
											class="senly-checkout__method-logos"
											aria-hidden="true"
										>
											<span
												v-for="option in methodLogos(method)"
												:key="option.id"
												class="senly-checkout__method-logo"
											>
												<RenderNode :node="option.logo" />
											</span>
										</span>
									</label>
									<div
										v-if="method.id === selectedMethod.id"
										class="senly-checkout__method-body"
									>
										<div v-if="selectedNetwork" class="senly-checkout__field">
											<label
												:id="networkLabelId"
												:for="networkTriggerId"
												class="senly-checkout__label"
											>
												<RenderNode :node="networkLabel" />
											</label>
											<SelectRoot
												:model-value="selectedNetwork.id"
												:disabled="methodLocked"
												@update:model-value="onNetworkSelect"
											>
												<SelectTrigger
													:id="networkTriggerId"
													:aria-labelledby="networkLabelId"
													class="senly-checkout__select"
												>
													<SelectValue
														v-slot="{ modelValue }"
														class="senly-checkout__select-value"
													>
														<NetworkOption
															v-if="networkById(modelValue)"
															:network="networkById(modelValue)!"
															block="senly-checkout"
														/>
													</SelectValue>
												</SelectTrigger>
												<SelectContent>
													<SelectItem
														v-for="option in networks"
														:key="option.id"
														:value="option.id"
														class="senly-checkout__select-item"
													>
														<NetworkOption
															:network="option"
															block="senly-checkout"
														/>
													</SelectItem>
												</SelectContent>
											</SelectRoot>
										</div>
										<CheckoutField
											:input-id="`${id}-phone`"
											:label="phoneLabel"
											:value="phone"
											type="tel"
											input-mode="tel"
											auto-complete="tel"
											:placeholder="phonePlaceholder"
											:disabled="processing"
											:message="errors.phone"
											@input="updateField('phone', $event)"
										/>
									</div>
								</div>
							</div>
							<label v-if="allowBusiness" class="senly-checkout__check">
								<input
									type="checkbox"
									:checked="business"
									:disabled="processing"
									@change="
										business = ($event.target as HTMLInputElement).checked
									"
								/>
								<span><RenderNode :node="businessLabel" /></span>
							</label>
						</fieldset>

						<div class="senly-checkout__submit">
							<button
								type="submit"
								class="senly-checkout__pay"
								:data-phase="phase"
								:aria-disabled="processing || succeeded ? true : undefined"
								:aria-describedby="statusId"
								@focus="onPayFocus"
								@blur="onPayBlur"
							>
								<span
									class="senly-checkout__pay-label"
									data-pay-label="idle"
									:aria-hidden="phase !== 'idle'"
								>
									<RenderNode :node="payText" />
								</span>
								<span
									class="senly-checkout__pay-label"
									data-pay-label="pending"
									:aria-hidden="phase !== 'pending'"
								>
									<RenderNode :node="pendingLabel" />
								</span>
								<span
									class="senly-checkout__sr-only"
									:aria-hidden="phase !== 'paid'"
								>
									<RenderNode :node="paidLabel" />
								</span>
								<span class="senly-checkout__pay-icon" aria-hidden="true">
									<span class="senly-checkout__pay-icon-scale">
										<PayIcon />
									</span>
								</span>
							</button>
							<p
								:id="statusId"
								class="senly-checkout__sr-only"
								role="status"
								aria-live="polite"
							>
								<RenderNode
									:node="
										processing ? approveText : succeeded ? successText : null
									"
								/>
							</p>
							<!-- The failure sits above the terms so the mandate stays on screen during a retry; its row animates its height. -->
							<p class="senly-checkout__sr-only" role="alert">
								<RenderNode :node="showFailure ? failureText : null" />
							</p>
							<div
								class="senly-checkout__collapse"
								:data-open="showFailure ? '' : undefined"
								:inert="!showFailure"
							>
								<div class="senly-checkout__collapse-inner">
									<p class="senly-checkout__failed">
										<span aria-hidden="true">
											<RenderNode
												:node="showFailure ? failureText : shownFailure"
											/>
										</span>
										<button
											v-if="onRetry"
											type="button"
											class="senly-checkout__retry"
											@click="retry"
										>
											<RenderNode :node="retryLabel" />
										</button>
									</p>
								</div>
							</div>
							<!-- The approval line and the terms share one cell, so the form never changes height while processing. -->
							<div
								class="senly-checkout__message"
								:data-state="processing ? 'approve' : 'terms'"
							>
								<p
									class="senly-checkout__approve"
									aria-hidden="true"
									:inert="!processing"
								>
									<RenderNode :node="approveText" />
								</p>
								<p
									v-if="termsText"
									class="senly-checkout__terms"
									:aria-hidden="processing ? true : undefined"
									:inert="processing"
								>
									<RenderNode :node="termsText" />
								</p>
							</div>
						</div>
					</form>

					<div
						v-if="receipt || receiptMounted"
						class="senly-checkout__success"
						:aria-hidden="receipt ? undefined : true"
						:data-hidden="receipt ? undefined : ''"
						:inert="!receipt"
					>
						<span class="senly-checkout__badge" aria-hidden="true">
							<CheckIcon />
						</span>
						<div class="senly-checkout__success-head">
							<h3
								ref="successTitleRef"
								class="senly-checkout__success-title"
								tabindex="-1"
							>
								<RenderNode :node="successText" />
							</h3>
							<p
								v-if="successDescription"
								class="senly-checkout__success-description"
							>
								<RenderNode :node="successDescription" />
							</p>
						</div>
						<dl class="senly-checkout__details">
							<div class="senly-checkout__detail">
								<dt><RenderNode :node="amountPaidLabel" /></dt>
								<dd><Money :value="total" /></dd>
							</div>
							<div class="senly-checkout__detail">
								<dt>{{ CHECKOUT_DEFAULTS.paidWithLabel }}</dt>
								<dd>
									<RenderNode
										:node="
											paymentMethodLabel ?? paidWith ?? selectedMethod.label
										"
									/>
								</dd>
							</div>
							<div v-if="reference" class="senly-checkout__detail">
								<dt>{{ CHECKOUT_DEFAULTS.referenceLabel }}</dt>
								<dd class="senly-checkout__mono" translate="no">
									<RenderNode :node="reference" />
								</dd>
							</div>
						</dl>
						<button
							type="button"
							class="senly-checkout__continue"
							@click="emit('continue')"
						>
							<RenderNode :node="continueLabel" />
						</button>
					</div>
				</div>

				<footer class="senly-checkout__footer">
					<RenderNode v-if="footer != null" :node="footer" />
					<span v-else>Powered by <strong>Senly</strong></span>
				</footer>
			</div>
		</div>
	</section>
</template>

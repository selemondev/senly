<script setup lang="ts">
import {
	CHECKOUT_DEFAULTS,
	type CheckoutFieldErrors,
	type CheckoutMobileMoneyChannel,
	type CheckoutPayInput,
	type CheckoutPaymentOption,
	checkoutMethodLabel,
	checkoutApproveText,
	checkoutClockOffset,
	checkoutPromptWait,
	checkoutDiscountRowIndex,
	checkoutFocusLost,
	checkoutFlowMachine,
	checkoutPayment,
	checkoutOrderView,
	checkoutTermsText,
	defaultCheckoutPaymentMethods,
	fill,
	hasCheckoutFieldErrors,
	NO_CHECKOUT_FIELD_ERRORS,
	PAYMENT_FLOW_STATUS_EVENT,
	paymentFlowView,
	isAbortError,
	isSafeHref,
	savedCheckoutPaymentMethods,
	selectCheckoutOption,
	stablecoinAssetLogo,
	validateCheckoutFields,
} from "@senly/billing-core";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/vue/select";
import type { AcceptableValue } from "reka-ui";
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

import { useMachineActor } from "../../internal/machine-actor";
import RenderNode from "../../internal/RenderNode";
import AnimatedNumber from "../portal/AnimatedNumber.vue";
import CheckoutField from "./CheckoutField.vue";
import { resyncInput, useControllable } from "./controllable";
import {
	BackIcon,
	CloseIcon,
	CoinIcon,
	InfoIcon,
	PaidCheckIcon as CheckIcon,
	PhoneIcon,
	progressIcons,
	TagIcon,
} from "./icons";
import MethodCollapse from "./MethodCollapse";
import { defaultNetworks, LogoMark } from "./NetworkLogos";
import NetworkOption from "./NetworkOption";
import PaybillInstructions from "./PaybillInstructions";
import StablecoinPayment, {
	type StablecoinReceipt,
} from "./stablecoin/StablecoinPayment";
import { tintStyle } from "./stablecoin/tint";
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
	savedMethods: undefined,
	defaultPaymentMethod: "",
	defaultNetwork: "",
	networkLabel: CHECKOUT_DEFAULTS.networkLabel,
	allowBusiness: false,
	businessLabel: CHECKOUT_DEFAULTS.businessLabel,
	payLabel: undefined,
	processingLabel: undefined,
	promptExpiresAt: undefined,
	pendingLabel: CHECKOUT_DEFAULTS.pendingLabel,
	paidLabel: CHECKOUT_DEFAULTS.paidLabel,
	error: undefined,
	retryLabel: undefined,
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
	nonce: undefined,
	discountOpen: undefined,
	client: undefined,
	wallets: () => [],
	onCurrencyChange: undefined,
	currencySwitchErrorMessage: CHECKOUT_DEFAULTS.currencySwitchFailedMessage,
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
				format: displayFormat.value,
				locales: props.locales,
				nonce: props.nonce,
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

function clientPaymentMethods(
	options: readonly CheckoutPaymentOption[],
): CheckoutPaymentMethod[] {
	const known = defaultNetworks();
	const result: CheckoutPaymentMethod[] = [];
	for (const option of options) {
		const kind = option.type === "mobile_money" ? "mobile-money" : "stablecoin";
		if (result.some((method) => method.kind === kind)) continue;
		const label = checkoutMethodLabel(
			{
				label:
					kind === "mobile-money"
						? CHECKOUT_DEFAULTS.mobileMoneyLabel
						: CHECKOUT_DEFAULTS.stablecoinLabel,
				currency: option.currency,
			},
			options,
		);
		result.push(
			option.type === "mobile_money"
				? {
						id: kind,
						kind,
						label,
						currency: option.currency,
						networks: option.networks.map((network) => ({
							id: network.id,
							label: network.name,
							logo: known.find((entry) => entry.id === network.id)?.logo,
						})),
					}
				: { id: kind, kind, label, currency: option.currency },
		);
	}
	return result;
}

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
const clientOptions = computed(() => clientSnapshot.value?.options);
const clientMethods = computed(() =>
	clientOptions.value?.status === "ready"
		? clientPaymentMethods(clientOptions.value.value)
		: null,
);
const savedRows = computed(() =>
	savedCheckoutPaymentMethods(props.savedMethods),
);
const optionsLoading = computed(
	() => props.client !== undefined && clientOptions.value?.status === "loading",
);
const optionsUnavailable = computed(
	() =>
		props.client !== undefined &&
		!optionsLoading.value &&
		!clientMethods.value?.length &&
		savedRows.value.length === 0,
);
const baseMethods = computed<CheckoutPaymentMethod[]>(() =>
	props.client !== undefined
		? (clientMethods.value ?? [])
		: props.paymentMethods?.length
			? props.paymentMethods
			: fallbackMethods,
);
const methods = computed<CheckoutPaymentMethod[]>(() =>
	savedRows.value.length > 0
		? [...savedRows.value, ...baseMethods.value]
		: baseMethods.value,
);
const methodId = useControllable(
	() => props.paymentMethod,
	props.defaultPaymentMethod,
	(next) => {
		emit("update:paymentMethod", next);
		emit("payment-method-change", next);
	},
);
const sessionCurrency = computed(() => clientSnapshot.value?.currency ?? null);
const selectedMethod = computed(() => {
	const currency = sessionCurrency.value;
	const currencyMethods = currency
		? methods.value.filter(
				(method) => !method.currency || method.currency === currency,
			)
		: methods.value;
	return (
		selectCheckoutOption(
			currencyMethods.length ? currencyMethods : methods.value,
			methodId.value,
		) ?? fallbackMethods[0]!
	);
});
const switchingTo = ref<string | null>(null);
const switchFailed = ref(false);
const stablecoinLocked = ref(false);
const stablecoinSelected = computed(
	() =>
		selectedMethod.value.kind === "stablecoin" && switchingTo.value === null,
);
const assetLogos = computed(() => {
	const option = clientOptions.value?.value.find(
		(entry) => entry.type === "stablecoin",
	);
	const symbols = new Set(
		option?.networks.flatMap((network) =>
			network.assets.map((asset) => asset.symbol),
		) ?? [],
	);
	return [...symbols].flatMap((symbol) => {
		const logo = stablecoinAssetLogo(symbol);
		return logo ? [{ symbol, logo }] : [];
	});
});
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
const channel = ref<CheckoutMobileMoneyChannel>("prompt");
const paybillAvailable = computed(
	() =>
		selectedMethod.value.kind === "mobile-money" &&
		clientOptions.value?.status === "ready" &&
		clientOptions.value.value.some(
			(option) =>
				option.type === "mobile_money" &&
				option.networks.some(
					(entry) =>
						entry.id === selectedNetwork.value?.id && entry.payWithReference,
				),
		),
);
const paybillChannel = computed(
	() => paybillAvailable.value && channel.value === "paybill",
);
const paybillExpired = ref(false);
const promptEnded = ref(false);
const channelOptions = [
	["prompt", CHECKOUT_DEFAULTS.promptChannelLabel],
	["paybill", CHECKOUT_DEFAULTS.paybillChannelLabel],
] as const;
function onChannelChange(value: CheckoutMobileMoneyChannel) {
	channel.value = value;
	errors.value = { ...errors.value, phone: null };
}
const business = ref(false);
const paidWith = shallowRef<VNodeChild>(null);
const stablecoinReceipt = shallowRef<StablecoinReceipt | null>(null);
const errors = ref<CheckoutFieldErrors>(NO_CHECKOUT_FIELD_ERRORS);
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
const shownDiscount = shallowRef(props.discount);
const shownError = shallowRef<VNodeChild>(props.discountError);
type ClientPayAttempt = {
	key: string;
	input: Omit<CheckoutPayInput, "idempotencyKey">;
};
let clientPay: ClientPayAttempt | null = null;
let clientPayController: AbortController | null = null;
let clientUnmounted = false;
let handledMobileAttemptId: string | null = null;
let stopClientPoll: (() => void) | null = null;
const clientReference = ref<string | null>(null);
onBeforeUnmount(() => {
	clientUnmounted = true;
	clientPayController?.abort();
	clientPayController = null;
	stopClientPoll?.();
	stopClientPoll = null;
});
watch(
	[
		phone,
		channel,
		() => selectedNetwork.value?.id,
		() => selectedMethod.value.id,
		sessionCurrency,
	],
	() => {
		clientPay = null;
	},
);

function newIdempotencyKey(): string {
	return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
}

function submitClientPay(attempt: ClientPayAttempt) {
	const client = props.client;
	if (!client) return;
	clientPayController?.abort();
	const controller = new AbortController();
	clientPayController = controller;
	flowActor.send({ type: "HOST_PROCESSING" });
	handledMobileAttemptId = null;
	paybillExpired.value = false;
	promptEnded.value = false;
	client.transport
		.pay({ ...attempt.input, idempotencyKey: attempt.key }, controller.signal)
		.then(
			(result) => {
				if (controller.signal.aborted || clientUnmounted) return;
				if (result.nextAction.type === "complete") {
					clientPay = null;
					stopClientPoll?.();
					stopClientPoll = null;
					flowActor.send({ type: "HOST_SUCCEEDED" });
					return;
				}
				stopClientPoll?.();
				stopClientPoll = client.pollAttempt();
			},
			() => {
				if (controller.signal.aborted || clientUnmounted) return;
				flowActor.send({ type: "HOST_FAILED" });
			},
		);
}

function switchToPhonePrompt() {
	clientPayController?.abort();
	clientPayController = null;
	stopClientPoll?.();
	stopClientPoll = null;
	clientPay = null;
	channel.value = "prompt";
	flowActor.send({ type: "HOST_IDLE" });
}

const flowActor = useMachineActor(
	checkoutFlowMachine,
	{ status: props.client ? "idle" : props.status },
	(event) => {
		if (event.type === "retry") {
			if (props.client) {
				if (clientPay) {
					submitClientPay(clientPay);
				} else {
					submitCurrentForm();
				}
				return;
			}
			props.onRetry?.();
			return;
		}
		paidWith.value = selectedNetwork.value?.label ?? selectedMethod.value.label;
		if (props.client && selectedMethod.value.kind === "saved") {
			const nextInput: Omit<CheckoutPayInput, "idempotencyKey"> = {
				selection: { id: selectedMethod.value.id },
				customer: {
					email: event.request.email,
					firstName: event.request.firstName,
					lastName: event.request.lastName,
				},
			};
			const prev = clientPay;
			const sameRequest =
				prev !== null &&
				"id" in prev.input.selection &&
				prev.input.selection.id === selectedMethod.value.id &&
				prev.input.customer?.email === event.request.email &&
				prev.input.customer?.firstName === event.request.firstName &&
				prev.input.customer?.lastName === event.request.lastName;
			clientPay = {
				key: sameRequest ? prev.key : newIdempotencyKey(),
				input: nextInput,
			};
			submitClientPay(clientPay);
			return;
		}
		if (props.client && event.request.network) {
			const selection: CheckoutPayInput["selection"] = paybillChannel.value
				? {
						type: "mobile_money",
						network: event.request.network,
						channel: "paybill",
					}
				: {
						type: "mobile_money",
						network: event.request.network,
						channel: "prompt",
						phone: event.request.phoneNumber,
					};
			const nextInput: Omit<CheckoutPayInput, "idempotencyKey"> = {
				selection,
				customer: {
					email: event.request.email,
					firstName: event.request.firstName,
					lastName: event.request.lastName,
				},
			};
			const prev = clientPay;
			const sameRequest =
				prev !== null &&
				"type" in prev.input.selection &&
				prev.input.selection.type === "mobile_money" &&
				prev.input.selection.network === event.request.network &&
				prev.input.selection.channel === selection.channel &&
				(selection.channel === "paybill" ||
					(prev.input.selection.channel === "prompt" &&
						prev.input.selection.phone === event.request.phoneNumber)) &&
				prev.input.customer?.email === event.request.email &&
				prev.input.customer?.firstName === event.request.firstName &&
				prev.input.customer?.lastName === event.request.lastName;
			clientPay = {
				key: sameRequest ? prev.key : newIdempotencyKey(),
				input: nextInput,
			};
			submitClientPay(clientPay);
			return;
		}
		emit("pay", event.request);
	},
);
watch(
	() => [props.client, props.status] as const,
	([client, status]) => {
		if (!client) flowActor.send(PAYMENT_FLOW_STATUS_EVENT[status]);
	},
	{ flush: "sync" },
);
const mobileAttempt = computed(() =>
	clientSnapshot.value?.attempt?.type === "mobile_money"
		? clientSnapshot.value.attempt
		: null,
);
watch(mobileAttempt, (attempt) => {
	if (!attempt || !clientPay) return;
	if (attempt.stage === "awaiting_approval") return;
	if (handledMobileAttemptId === attempt.id) return;
	handledMobileAttemptId = attempt.id;
	clientPay = null;
	stopClientPoll?.();
	stopClientPoll = null;
	if (attempt.stage === "succeeded") {
		clientReference.value = attempt.reference;
		flowActor.send({ type: "HOST_SUCCEEDED" });
	} else {
		paybillExpired.value =
			attempt.stage === "expired" && attempt.payWithReference !== null;
		promptEnded.value = attempt.payWithReference === null;
		flowActor.send({ type: "HOST_FAILED" });
	}
});
const flow = computed(() => paymentFlowView(flowActor.snapshot.value));
const failed = computed(() => flow.value.status === "failed");
const showFailure = computed(() => flow.value.failureShown);
const networkName = computed(
	() => selectedNetwork.value?.label ?? CHECKOUT_DEFAULTS.mobileMoneyLabel,
);
const failureText = computed(
	() =>
		props.error ??
		(paybillExpired.value
			? CHECKOUT_DEFAULTS.paybillExpiredMessage
			: promptEnded.value
				? fill(CHECKOUT_DEFAULTS.promptNotConfirmedMessage, {
						network: networkName.value,
					})
				: CHECKOUT_DEFAULTS.failureMessage),
);
const retryText = computed(
	() =>
		props.retryLabel ??
		(promptEnded.value && !paybillExpired.value
			? CHECKOUT_DEFAULTS.resendPromptLabel
			: CHECKOUT_DEFAULTS.retryLabel),
);
const shownFailure = shallowRef<VNodeChild>(failureText.value);
watch([failed, failureText], () => {
	if (failed.value) shownFailure.value = failureText.value;
});
const announcement = ref("");
const typing = ref(false);
let hadDiscount = Boolean(props.discount);
let focusInDiscount = false;
const visibleDiscount = computed(() => props.discount ?? shownDiscount.value);

watch(
	() => props.discount,
	(discount) => {
		if (discount) shownDiscount.value = discount;
	},
);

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

const processing = computed(() => flow.value.status === "processing");
const succeeded = computed(() => flow.value.status === "succeeded");
const phase = computed(() => flow.value.phase);
const locked = computed(() => flow.value.locked);
const receipt = computed(() => flow.value.receipt);
const receiptMounted = computed(() => flow.value.receiptMounted);
watch(
	receipt,
	(shown) => {
		if (shown && checkoutFocusLost(formRef.value))
			successTitleRef.value?.focus();
	},
	{ flush: "post" },
);

onMounted(() => {
	document.addEventListener("pointerdown", onPointer, true);
	showDiscountError();
	updateTyping();
});

onBeforeUnmount(() => {
	document.removeEventListener("pointerdown", onPointer, true);
	clearTimeout(typingTimer);
});

const applying = computed(() => props.discountStatus === "applying");
const revealOpen = computed(() => discountOpenValue.value && !props.discount);
const showAddDiscount = computed(() => !revealOpen.value && !props.discount);
const subscription = computed(() => props.mode === "subscription");
const payText = computed(
	() =>
		props.payLabel ??
		(subscription.value
			? CHECKOUT_DEFAULTS.subscribeLabel
			: CHECKOUT_DEFAULTS.payLabel),
);
const approveText = computed(
	() =>
		props.processingLabel ??
		(paybillChannel.value
			? CHECKOUT_DEFAULTS.paybillWaitingLabel
			: checkoutApproveText(phone.value)),
);
const paybillView = computed(() =>
	processing.value &&
	paybillChannel.value &&
	mobileAttempt.value?.stage === "awaiting_approval"
		? mobileAttempt.value.payWithReference
		: null,
);
const promptPending = computed(
	() =>
		processing.value &&
		selectedMethod.value.kind === "mobile-money" &&
		!paybillChannel.value,
);
const promptWindow = computed(() => {
	if (!promptPending.value) return null;
	if (props.client) {
		const attempt = mobileAttempt.value;
		return attempt?.stage === "awaiting_approval" && attempt.expiresAt !== null
			? { expiresAt: attempt.expiresAt, serverTime: attempt.serverTime }
			: null;
	}
	return props.promptExpiresAt
		? { expiresAt: props.promptExpiresAt, serverTime: null }
		: null;
});
const promptExpiresAtValue = computed(
	() => promptWindow.value?.expiresAt ?? null,
);
const promptClockOffset = computed(() =>
	checkoutClockOffset(promptWindow.value?.serverTime ?? null, Date.now()),
);
const promptNow = ref(Date.now());
watch(
	promptExpiresAtValue,
	(expiresAt, _previous, onCleanup) => {
		if (expiresAt === null) return;
		promptNow.value = Date.now();
		const timer = window.setInterval(() => {
			promptNow.value = Date.now();
		}, 1000);
		onCleanup(() => window.clearInterval(timer));
	},
	{ immediate: true },
);
const promptWait = computed(() =>
	promptExpiresAtValue.value === null
		? null
		: checkoutPromptWait({
				expiresAt: promptExpiresAtValue.value,
				clockOffsetMs: promptClockOffset.value,
				now: promptNow.value,
			}),
);
const promptHint = computed(() =>
	promptPending.value
		? fill(CHECKOUT_DEFAULTS.promptPinHint, { network: networkName.value })
		: null,
);
const promptTimeText = computed(() =>
	promptWait.value?.kind === "counting"
		? fill(CHECKOUT_DEFAULTS.promptTimeLeftLabel, {
				time: promptWait.value.time,
			})
		: promptWait.value?.kind === "confirming"
			? fill(CHECKOUT_DEFAULTS.promptConfirmingLabel, {
					network: networkName.value,
				})
			: null,
);
const termsText = computed(
	() => props.terms ?? checkoutTermsText(props.mode, props.merchant?.name),
);
const successText = computed(
	() =>
		props.successTitle ??
		(subscription.value
			? CHECKOUT_DEFAULTS.subscriptionSuccessTitle
			: CHECKOUT_DEFAULTS.paymentSuccessTitle),
);

function submitCurrentForm() {
	if (locked.value || stablecoinSelected.value || switchingTo.value !== null)
		return;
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
		paybillChannel.value ? "paybill" : "prompt",
	);
	const invalid = hasCheckoutFieldErrors(next);
	errors.value = next;
	if (invalid) {
		flowActor.send({ type: "SUBMIT_INVALID" });
		focusFirstError();
		return;
	}
	flowActor.send({
		type: "PAY",
		request: checkoutPayment(values, {
			business: business.value,
			paymentMethod: selectedMethod.value.id,
			network: selectedNetwork.value?.id ?? null,
		}),
	});
}

function handleSubmit(event: Event) {
	event.preventDefault();
	submitCurrentForm();
}

function focusFirstError() {
	void nextTick(() =>
		formRef.value
			?.querySelector<HTMLInputElement>(
				'.senly-checkout__input[aria-invalid="true"]',
			)
			?.focus(),
	);
}

function validateContact(): CheckoutPayInput["customer"] | null {
	const next = validateCheckoutFields(
		{
			email: emailValue.value,
			firstName: firstNameValue.value,
			lastName: lastNameValue.value,
			phoneNumber: phone.value,
		},
		{
			emailRequiredMessage: props.emailRequiredMessage,
			emailInvalidMessage: props.emailInvalidMessage,
			firstNameRequiredMessage: props.firstNameRequiredMessage,
			lastNameRequiredMessage: props.lastNameRequiredMessage,
			requiredMessage: props.requiredMessage,
			invalidMessage: props.invalidMessage,
			kenyanPhoneMessage: props.kenyanPhoneMessage,
		},
		"stablecoin",
		null,
	);
	errors.value = next;
	if (!hasCheckoutFieldErrors(next))
		return {
			email: emailValue.value,
			firstName: firstNameValue.value,
			lastName: lastNameValue.value,
		};
	focusFirstError();
	return null;
}

function onStablecoinLock(lockedNow: boolean) {
	stablecoinLocked.value = lockedNow;
}

function onStablecoinPaid(paid: StablecoinReceipt) {
	stablecoinReceipt.value = paid;
	flowActor.send({ type: "HOST_SUCCEEDED" });
}

function retry() {
	errors.value = NO_CHECKOUT_FIELD_ERRORS;
	flowActor.send({
		type: "RETRY",
		hostRetries: props.onRetry !== undefined || props.client !== undefined,
	});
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

const checkedMethodId = computed(
	() => switchingTo.value ?? selectedMethod.value.id,
);

async function syncMethodRadios() {
	await nextTick();
	for (const radio of formRef.value?.querySelectorAll<HTMLInputElement>(
		".senly-checkout__method-radio",
	) ?? [])
		radio.checked = radio.value === checkedMethodId.value;
}

function chooseMethod(method: CheckoutPaymentMethod) {
	switchFailed.value = false;
	const currency = method.currency;
	const client = props.client;
	if (!client || !currency || currency === sessionCurrency.value) {
		methodId.value = method.id;
		void syncMethodRadios();
		return;
	}
	switchingTo.value = method.id;
	void syncMethodRadios();
	client.switchCurrency(currency).then(
		() => {
			switchingTo.value = null;
			methodId.value = method.id;
			props.onCurrencyChange?.(currency);
			void syncMethodRadios();
		},
		(error) => {
			switchingTo.value = null;
			if (!isAbortError(error)) switchFailed.value = true;
			void syncMethodRadios();
		},
	);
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
	return (
		method.icon ??
		(method.kind === "mobile-money" || method.kind === "saved"
			? h(PhoneIcon)
			: method.kind === "stablecoin"
				? h(CoinIcon)
				: null)
	);
}

function methodLogos(
	method: CheckoutPaymentMethod,
): { id: string; logo?: VNodeChild }[] {
	if (method.kind === "stablecoin")
		return assetLogos.value.map(({ symbol, logo }) => ({
			id: symbol,
			logo: h(LogoMark, { logo, size: 18 }),
		}));
	if (checkedMethodId.value === method.id && selectedNetwork.value?.logo)
		return [selectedNetwork.value];
	return method.networks?.filter((option) => option.logo) ?? [];
}

function networkById(value: AcceptableValue | AcceptableValue[] | undefined) {
	return networks.value.find((item) => item.id === value);
}

function onNetworkSelect(next: AcceptableValue) {
	if (next) networkId.value = String(next);
}

const orderView = computed(() =>
	checkoutOrderView(
		props.client !== undefined,
		clientSnapshot.value?.options.status,
		clientSnapshot.value?.totals,
		props.lineItemImages,
	),
);
const serverDisplay = computed(() =>
	orderView.value.status === "server" ? orderView.value.display : null,
);
const fromProps = computed(() => orderView.value.status === "props");
const displayFormat = computed(
	() => serverDisplay.value?.format ?? props.format,
);
const displayPrice = computed(() =>
	fromProps.value ? props.price : serverDisplay.value?.price,
);
const displayTotal = computed(() =>
	fromProps.value ? props.total : serverDisplay.value?.total,
);
const displayItems = computed(() =>
	fromProps.value ? props.items : (serverDisplay.value?.items ?? []),
);
const displaySummary = computed(() =>
	fromProps.value ? props.summary : (serverDisplay.value?.summary ?? []),
);
const orderTitle = computed(
	() =>
		props.product?.name ??
		serverDisplay.value?.title ??
		CHECKOUT_DEFAULTS.orderTitle,
);
const hasDiscount = computed(() =>
	Boolean(props.onApplyDiscount || props.discount),
);
const discountAt = computed(() =>
	checkoutDiscountRowIndex(displaySummary.value),
);
const rowsBefore = computed(() =>
	displaySummary.value.slice(0, discountAt.value),
);
const rowsAfter = computed(() => displaySummary.value.slice(discountAt.value));
const hasThumbs = computed(() =>
	displayItems.value.some((item) => "image" in item && Boolean(item.image)),
);
</script>

<template>
	<section
		class="senly-checkout"
		:data-status="flow.status"
		:aria-labelledby="titleId"
	>
		<div class="senly-checkout__layout">
			<div class="senly-checkout__order">
				<header v-if="onBack || merchant" class="senly-checkout__merchant">
					<button
						v-if="onBack"
						type="button"
						class="senly-checkout__back"
						:aria-label="backLabel"
						@click="onBack"
					>
						<BackIcon />
					</button>
					<span v-if="merchant?.logo" class="senly-checkout__logo">
						<RenderNode :node="merchant.logo" />
					</span>
					<span
						v-if="merchant"
						class="senly-checkout__merchant-name"
						:title="merchant.name"
						>{{ merchant.name }}</span
					>
				</header>

				<div
					class="senly-checkout__summary"
					:data-thumbs="hasThumbs ? '' : undefined"
				>
					<div
						class="senly-checkout__headline"
						:aria-busy="orderView.status === 'loading' ? true : undefined"
					>
						<h2 :id="titleId" class="senly-checkout__title">
							<template v-if="orderView.status === 'loading' && !product"
								><span class="senly-checkout__sr-only">{{
									CHECKOUT_DEFAULTS.orderTitle
								}}</span
								><span
									class="senly-checkout__skeleton senly-checkout__skeleton--title"
									aria-hidden="true"
							/></template>
							<template v-else-if="subscription"
								>Subscribe to <RenderNode :node="orderTitle"
							/></template>
							<RenderNode v-else :node="orderTitle" />
						</h2>
						<template v-if="orderView.status === 'loading'">
							<p class="senly-checkout__sr-only" role="status">
								{{ CHECKOUT_DEFAULTS.totalsLoadingMessage }}
							</p>
							<span
								class="senly-checkout__skeleton senly-checkout__skeleton--price"
								aria-hidden="true"
							/>
						</template>
						<p
							v-else-if="orderView.status === 'failed'"
							class="senly-checkout__description"
							role="status"
						>
							{{ CHECKOUT_DEFAULTS.totalsUnavailableMessage }}
						</p>
						<p v-else class="senly-checkout__price">
							<span class="senly-checkout__price-value">
								<Money :value="displayPrice" />
							</span>
							<span v-if="priceNote" class="senly-checkout__price-note">
								<RenderNode :node="priceNote" />
							</span>
						</p>
						<p v-if="product?.description" class="senly-checkout__description">
							<RenderNode :node="product.description" />
						</p>
					</div>

					<ul v-if="displayItems.length > 0" class="senly-checkout__items">
						<li
							v-for="(item, index) in displayItems"
							:key="index"
							class="senly-checkout__item"
						>
							<span
								v-if="'image' in item && item.image"
								class="senly-checkout__thumb"
							>
								<RenderNode :node="item.image" />
							</span>
							<div class="senly-checkout__item-body">
								<span class="senly-checkout__item-name">
									<RenderNode :node="item.name" />
								</span>
								<span
									v-if="
										('description' in item && item.description) || item.quantity
									"
									class="senly-checkout__item-meta"
									><RenderNode
										:node="'description' in item ? item.description : undefined"
									/><template
										v-if="
											'description' in item && item.description && item.quantity
										"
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
						v-if="orderView.status === 'loading'"
						class="senly-checkout__totals"
						aria-hidden="true"
					>
						<div class="senly-checkout__rows">
							<div
								v-for="row in [0, 1]"
								:key="row"
								class="senly-checkout__row"
								data-skeleton=""
								:data-emphasis="row === 1 ? '' : undefined"
							>
								<span
									class="senly-checkout__skeleton senly-checkout__skeleton--row-label"
								/>
								<span
									class="senly-checkout__skeleton senly-checkout__skeleton--amount"
								/>
							</div>
						</div>
					</div>
					<div
						v-else-if="displaySummary.length > 0 || hasDiscount"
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
						<div
							v-if="hasDiscount"
							ref="discountBlockRef"
							class="senly-checkout__discount"
							:data-locked="locked ? '' : undefined"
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
								:inert="!showAddDiscount || locked"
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
								:inert="!revealOpen || locked"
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
										<div class="senly-checkout__discount-code" :inert="locked">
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
												v-if="
													visibleDiscount?.amount !== undefined && fromProps
												"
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
									v-if="notice.action && isSafeHref(notice.action.href)"
									class="senly-checkout__link"
									:href="notice.action.href"
								>
									<RenderNode :node="notice.action.label" />
								</a>
								<span
									v-else-if="notice.action"
									class="senly-checkout__notice-text"
								>
									<RenderNode :node="notice.action.label" />
								</span>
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
								:disabled="locked || stablecoinLocked"
								:message="errors.email"
								@input="updateField('email', $event)"
							/>
							<CheckoutField
								:input-id="`${id}-firstName`"
								:label="firstNameLabel"
								:value="firstNameValue"
								auto-complete="given-name"
								:disabled="locked || stablecoinLocked"
								:message="errors.firstName"
								@input="updateField('firstName', $event)"
							/>
							<CheckoutField
								:input-id="`${id}-lastName`"
								:label="lastNameLabel"
								:value="lastNameValue"
								auto-complete="family-name"
								:disabled="locked || stablecoinLocked"
								:message="errors.lastName"
								@input="updateField('lastName', $event)"
							/>
						</fieldset>

						<fieldset class="senly-checkout__section">
							<legend class="senly-checkout__heading">
								<RenderNode :node="paymentHeading" />
							</legend>
							<div
								v-if="optionsLoading"
								class="senly-checkout__methods"
								aria-busy="true"
							>
								<p class="senly-checkout__sr-only" role="status">
									{{ CHECKOUT_DEFAULTS.paymentMethodsLoadingMessage }}
								</p>
								<div
									v-for="row in [0, 1]"
									:key="row"
									class="senly-checkout__method"
									data-skeleton=""
									aria-hidden="true"
								>
									<span class="senly-checkout__method-header">
										<span
											class="senly-checkout__skeleton senly-checkout__skeleton--radio"
										/>
										<span
											class="senly-checkout__skeleton senly-checkout__skeleton--label"
										/>
									</span>
								</div>
							</div>
							<div
								v-else-if="optionsUnavailable"
								class="senly-checkout__notice"
								role="status"
							>
								<InfoIcon />
								<div class="senly-checkout__notice-body">
									<p class="senly-checkout__notice-title">
										{{ CHECKOUT_DEFAULTS.paymentUnavailableMessage }}
									</p>
								</div>
							</div>
							<div v-else class="senly-checkout__methods">
								<div
									v-for="method in methods"
									:key="method.id"
									class="senly-checkout__method"
									:data-selected="
										method.id === checkedMethodId ? '' : undefined
									"
									:aria-busy="switchingTo === method.id || undefined"
								>
									<label class="senly-checkout__method-header">
										<input
											type="radio"
											class="senly-checkout__method-radio"
											:name="`${id}-method`"
											:value="method.id"
											:checked="method.id === checkedMethodId"
											:disabled="
												locked || stablecoinLocked || switchingTo !== null
											"
											@change="chooseMethod(method)"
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
											v-if="method.detail"
											class="senly-checkout__method-detail"
										>
											{{ method.detail }}
										</span>
										<span
											v-if="switchingTo === method.id"
											class="senly-checkout__spinner"
											aria-hidden="true"
										/>
										<span
											v-else-if="methodLogos(method).length > 0"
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
									<template v-if="method.kind === 'saved'" />
									<template v-else-if="method.kind === 'stablecoin'">
										<MethodCollapse
											v-if="client"
											:open="
												switchingTo === null && method.id === selectedMethod.id
											"
										>
											<div class="senly-checkout__method-body">
												<StablecoinPayment
													:client="client"
													:wallets="wallets"
													:customer="{
														email: emailValue,
														firstName: firstNameValue,
														lastName: lastNameValue,
													}"
													:validate-contact="validateContact"
													:on-lock-change="onStablecoinLock"
													:on-paid="onStablecoinPaid"
												/>
											</div>
										</MethodCollapse>
									</template>
									<MethodCollapse
										v-else
										:open="
											switchingTo === null && method.id === selectedMethod.id
										"
									>
										<div class="senly-checkout__method-body">
											<PaybillInstructions
												v-if="paybillView"
												:view="paybillView"
												@switch-to-prompt="switchToPhonePrompt"
											/>
											<template v-else>
												<div
													v-if="selectedNetwork"
													class="senly-checkout__field"
												>
													<label
														:id="networkLabelId"
														:for="networkTriggerId"
														class="senly-checkout__label"
													>
														<RenderNode :node="networkLabel" />
													</label>
													<Select
														:model-value="selectedNetwork.id"
														:disabled="locked"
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
														<SelectContent :nonce="props.nonce">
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
													</Select>
												</div>
												<fieldset
													v-if="paybillAvailable"
													class="senly-checkout__channels"
													:disabled="locked"
												>
													<legend class="senly-checkout__sr-only">
														{{ CHECKOUT_DEFAULTS.channelLabel }}
													</legend>
													<label
														v-for="[value, label] in channelOptions"
														:key="value"
														class="senly-checkout__channel"
													>
														<input
															type="radio"
															:name="`${id}-channel`"
															:value="value"
															:checked="channel === value"
															@change="onChannelChange(value)"
														/>
														{{ label }}
													</label>
												</fieldset>
												<p
													v-if="paybillChannel"
													class="senly-checkout__stablecoin-note"
												>
													{{
														fill(CHECKOUT_DEFAULTS.paybillNote, {
															network: selectedNetwork?.label ?? "",
														})
													}}
												</p>
												<CheckoutField
													v-else
													:input-id="`${id}-phone`"
													:label="phoneLabel"
													:value="phone"
													type="tel"
													input-mode="tel"
													auto-complete="tel"
													:placeholder="phonePlaceholder"
													:disabled="locked || stablecoinLocked"
													:message="errors.phone"
													@input="updateField('phone', $event)"
												/>
											</template>
										</div>
									</MethodCollapse>
								</div>
							</div>
							<p
								v-if="switchFailed"
								class="senly-checkout__field-error"
								role="alert"
							>
								{{ currencySwitchErrorMessage }}
							</p>
							<label v-if="allowBusiness" class="senly-checkout__check">
								<input
									type="checkbox"
									:checked="business"
									:disabled="locked"
									@change="
										business = ($event.target as HTMLInputElement).checked
									"
								/>
								<span><RenderNode :node="businessLabel" /></span>
							</label>
						</fieldset>

						<div
							v-if="
								!(stablecoinSelected || optionsLoading || optionsUnavailable)
							"
							class="senly-checkout__submit"
						>
							<button
								type="submit"
								class="senly-checkout__pay"
								:data-phase="phase"
								:aria-disabled="locked ? true : undefined"
								:aria-describedby="statusId"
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
								<template v-if="processing">
									<RenderNode :node="approveText" />
									<template v-if="promptHint">{{ " " + promptHint }}</template>
								</template>
								<RenderNode v-else :node="succeeded ? successText : null" />
							</p>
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
											v-if="onRetry || client"
											type="button"
											class="senly-checkout__retry"
											@click="retry"
										>
											<RenderNode :node="retryText" />
										</button>
									</p>
								</div>
							</div>
							<div
								class="senly-checkout__message"
								:data-state="processing ? 'approve' : 'terms'"
							>
								<div
									class="senly-checkout__approve"
									aria-hidden="true"
									:inert="!processing"
								>
									<p><RenderNode :node="approveText" /></p>
									<p v-if="promptHint" class="senly-checkout__approve-hint">
										{{ promptHint }}
									</p>
									<p
										v-if="promptTimeText"
										class="senly-checkout__pill senly-checkout__approve-time"
									>
										{{ promptTimeText }}
									</p>
								</div>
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
						:data-tinted="stablecoinReceipt?.tint ? '' : undefined"
						:style="tintStyle(stablecoinReceipt?.tint ?? null)"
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
								<dd><Money :value="displayTotal" /></dd>
							</div>
							<div class="senly-checkout__detail">
								<dt>{{ CHECKOUT_DEFAULTS.paidWithLabel }}</dt>
								<dd>
									<RenderNode
										:node="
											paymentMethodLabel ??
											stablecoinReceipt?.paidWith ??
											paidWith ??
											selectedMethod.label
										"
									/>
								</dd>
							</div>
							<div
								v-if="
									reference || clientReference || stablecoinReceipt?.reference
								"
								class="senly-checkout__detail"
							>
								<dt>{{ CHECKOUT_DEFAULTS.referenceLabel }}</dt>
								<dd class="senly-checkout__mono" translate="no">
									<RenderNode
										:node="
											reference ??
											clientReference ??
											stablecoinReceipt?.reference
										"
									/>
								</dd>
							</div>
						</dl>
						<a
							v-if="stablecoinReceipt?.explorerHref"
							class="senly-checkout__success-link"
							:href="stablecoinReceipt.explorerHref"
							target="_blank"
							rel="noopener noreferrer"
						>
							{{ stablecoinReceipt.explorerLabel }}
						</a>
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

import { currencyExponent, KENYAN_PHONE_MESSAGE } from "@senly/shared";

import type {
	CheckoutPaymentOption,
	CheckoutSessionTotals,
} from "./checkout-client";
import type {
	CheckoutClientSnapshot,
	CheckoutOptionsStatus,
} from "./checkout-client-store";
import type { AnimatedNumberFormat } from "./format";
import {
	maskPhone,
	mobileMoneyPhoneNumber,
	validateEmail,
	validateMobileMoneyPhone,
} from "./validation";

export type CheckoutStatus = "idle" | "processing" | "succeeded" | "failed";

export type CheckoutDiscountStatus = "idle" | "applying";

export type CheckoutMode = "payment" | "subscription";

export type CheckoutMerchant<Node = string> = {
	name: string;
	logo?: Node;
};

export type CheckoutProduct<Node = string> = {
	name: Node;
	description?: Node;
};

export type CheckoutLineItem<Node = string> = {
	name: Node;
	description?: Node;
	quantity?: number;
	image?: Node;
	amount: Node | number;
};

export type CheckoutSummaryRow<Node = string> = {
	label: Node;
	value: Node | number;
	emphasis?: boolean;
};

export type CheckoutDiscount<Node = string> = {
	code: string;
	amount?: Node | number;
	label?: Node;
};

export type CheckoutNotice<Node = string> = {
	title: Node;
	description?: Node;
	action?: { label: Node; href: string };
};

export type CheckoutNetwork<Node = string> = {
	id: string;
	label: string;
	logo?: Node;
};

export type CheckoutPaymentMethodKind =
	| "free"
	| "hosted"
	| "saved"
	| "mobile-money"
	| "stablecoin";

export type CheckoutSavedMethod<Node = string> = {
	id: string;
	label: Node;
	detail?: string;
	icon?: Node;
	currency?: string;
};

export type CheckoutPaymentMethod<Node = string> = {
	id: string;
	kind: CheckoutPaymentMethodKind;
	label: Node;
	detail?: string;
	icon?: Node;
	networks?: CheckoutNetwork<Node>[];
	currency?: string;
	provider?: {
		id: string;
		methodIcon?: "card" | "phone" | "wallet";
		title: string;
		description: string;
		cards: boolean;
		action: string;
	};
};

export function hostedCheckoutMethod(
	option: Extract<CheckoutPaymentOption, { type: "hosted" }>,
): CheckoutPaymentMethod {
	const { id, label, currency, provider } = option;
	const method = { id, label, currency, kind: "hosted" as const };
	if (!provider) return method;
	const cards = provider.methods.some(({ type }) => type === "card");
	const grouped = provider.methods.length > 1;
	const channel = provider.methods[0];
	return {
		...method,
		provider: {
			id: provider.id,
			...(provider.id === "paystack" && {
				methodIcon: grouped
					? "wallet"
					: channel?.type === "mobile_money"
						? "phone"
						: "card",
			}),
			title: grouped ? provider.name : (channel?.name ?? label),
			action: `Continue to ${provider.name}`,
			description: grouped
				? provider.methods.map(({ name }) => name).join(" · ")
				: provider.name,
			cards:
				cards &&
				["stripe", "paystack", "flutterwave", "bachs"].includes(provider.id),
		},
	};
}

export type CheckoutPayment = {
	email: string;
	firstName: string;
	lastName: string;
	phoneNumber: string;
	business: boolean;
	paymentMethod: string;
	network: string | null;
};

export type CheckoutFieldErrors = {
	email: string | null;
	firstName: string | null;
	lastName: string | null;
	phone: string | null;
};

export type CheckoutFieldValues = {
	email: string;
	firstName: string;
	lastName: string;
	phoneNumber: string;
};

export type CheckoutFieldMessages = {
	emailRequiredMessage: string;
	emailInvalidMessage: string;
	firstNameRequiredMessage: string;
	lastNameRequiredMessage: string;
	requiredMessage: string;
	invalidMessage: string;
	kenyanPhoneMessage: string;
};

export type CheckoutPayPhase = "idle" | "pending" | "paid";

export const CHECKOUT_DEFAULTS = {
	backLabel: "Back",
	discountLabel: "Add discount code",
	discountRowLabel: "Discount",
	discountPlaceholder: "Discount code",
	applyLabel: "Apply",
	discountAppliedMessage: "Discount applied",
	discountRemovedMessage: "Discount removed",
	emailLabel: "Email",
	emailPlaceholder: "",
	firstNameLabel: "First name",
	lastNameLabel: "Last name",
	phoneLabel: "Phone number",
	phonePlaceholder: "07XX XXX XXX",
	networkLabel: "Network",
	businessLabel: "I'm purchasing as a business",
	pendingLabel: "Processing",
	paidLabel: "Paid",
	retryLabel: "Try again",
	amountPaidLabel: "Amount paid",
	continueLabel: "Continue",
	emailRequiredMessage: "Enter your email.",
	emailInvalidMessage: "Enter a valid email address.",
	firstNameRequiredMessage: "Enter your first name.",
	lastNameRequiredMessage: "Enter your last name.",
	requiredMessage: "Enter your phone number.",
	invalidMessage: "Use digits, spaces and + only.",
	kenyanPhoneMessage: KENYAN_PHONE_MESSAGE,
	contactHeading: "Contact information",
	paymentHeading: "Payment method",
	failureMessage: "The payment did not go through.",
	paidWithLabel: "Paid with",
	referenceLabel: "Reference",
	mobileMoneyLabel: "Mobile money",
	payLabel: "Pay",
	subscribeLabel: "Subscribe",
	paymentSuccessTitle: "Payment successful",
	noPaymentRequiredTitle: "No payment required",
	checkoutCompleteTitle: "Checkout complete",
	subscriptionSuccessTitle: "Subscription started",
	removeDiscountLabel: "Remove discount {code}",
	quantityLabel: "Qty {quantity}",
	stablecoinLabel: "Stablecoins",
	paymentUnavailableMessage: "Payment is not available right now.",
	paymentMethodsLoadingMessage: "Loading payment methods.",
	totalsLoadingMessage: "Loading the order total.",
	totalsUnavailableMessage: "The order total is not available right now.",
	orderTitle: "Order summary",
	unnamedMerchant: "the merchant",
	currencySwitchFailedMessage: "The payment method could not be changed.",
	promptPinHint:
		"Enter the {network} PIN on the phone prompt. Checkout never asks for the PIN.",
	promptTimeLeftLabel: "Time left to approve: {time}",
	promptConfirmingLabel: "Waiting for {network} to confirm",
	promptNotConfirmedMessage: "{network} did not confirm the payment.",
	resendPromptLabel: "Send the prompt again",
} as const;

export const NO_CHECKOUT_FIELD_ERRORS: CheckoutFieldErrors = {
	email: null,
	firstName: null,
	lastName: null,
	phone: null,
};

export const CHECKOUT_RECEIPT_DELAY_MS = 1400;
/** Duration of the success view's fade-out, in milliseconds. */
export const CHECKOUT_RECEIPT_EXIT_MS = 220;

export function defaultCheckoutPaymentMethods<Node>(
	networks: CheckoutNetwork<Node>[],
): CheckoutPaymentMethod<Node | string>[] {
	return [
		{
			id: "mobile-money",
			kind: "mobile-money",
			label: CHECKOUT_DEFAULTS.mobileMoneyLabel,
			networks,
		},
	];
}

/** Converts saved chargeable methods into leading checkout method rows. */
export function savedCheckoutPaymentMethods<Node>(
	savedMethods: readonly CheckoutSavedMethod<Node>[] | undefined,
): CheckoutPaymentMethod<Node>[] {
	if (!savedMethods?.length) return [];
	return savedMethods.map((method) => ({
		id: method.id,
		kind: "saved",
		label: method.label,
		detail: method.detail,
		icon: method.icon,
		currency: method.currency,
	}));
}

/** The option matching `id`, falling back to the first one. */
export function selectCheckoutOption<Option extends { id: string }>(
	options: readonly Option[],
	id: string,
): Option | undefined {
	return options.find((option) => option.id === id) ?? options[0];
}

export function validateCheckoutFields(
	values: CheckoutFieldValues,
	messages: CheckoutFieldMessages,
	kind: CheckoutPaymentMethodKind,
	network: string | null,
	contactOnFile = false,
): CheckoutFieldErrors {
	return {
		email: contactOnFile
			? null
			: validateEmail(
					values.email,
					messages.emailRequiredMessage,
					messages.emailInvalidMessage,
				),
		firstName:
			contactOnFile || values.firstName.trim()
				? null
				: messages.firstNameRequiredMessage,
		lastName:
			contactOnFile || values.lastName.trim()
				? null
				: messages.lastNameRequiredMessage,
		phone:
			kind === "mobile-money"
				? validateMobileMoneyPhone(
						values.phoneNumber,
						network,
						messages.requiredMessage,
						messages.invalidMessage,
						messages.kenyanPhoneMessage,
					)
				: null,
	};
}

/** The method's label, followed by its currency code when the methods span two or more currencies. */
export function checkoutMethodLabel(
	method: { label: string; currency?: string },
	methods: readonly { currency?: string }[],
): string {
	const currencies = new Set(
		methods.flatMap((entry) => (entry.currency ? [entry.currency] : [])),
	);
	return currencies.size >= 2 && method.currency
		? `${method.label} (${method.currency})`
		: method.label;
}

export function hasCheckoutFieldErrors(errors: CheckoutFieldErrors): boolean {
	return Boolean(
		errors.email || errors.firstName || errors.lastName || errors.phone,
	);
}

export function checkoutPayment(
	values: CheckoutFieldValues,
	choice: Pick<CheckoutPayment, "business" | "paymentMethod" | "network">,
): CheckoutPayment {
	return {
		email: values.email.trim(),
		firstName: values.firstName.trim(),
		lastName: values.lastName.trim(),
		phoneNumber: mobileMoneyPhoneNumber(values.phoneNumber, choice.network),
		business: choice.business,
		paymentMethod: choice.paymentMethod,
		network: choice.network,
	};
}

export function checkoutPayPhase(status: CheckoutStatus): CheckoutPayPhase {
	return status === "succeeded"
		? "paid"
		: status === "processing"
			? "pending"
			: "idle";
}

export function checkoutApproveText(phone: string): string {
	const maskedPhone = phone.trim() ? maskPhone(phone) : null;
	return maskedPhone
		? `Approve the payment on your phone (${maskedPhone})`
		: "Approve the payment on your phone";
}

export function checkoutProcessingMessage(
	kind: CheckoutPaymentMethodKind,
	phone: string,
	snapshot: CheckoutClientSnapshot | null,
) {
	const phonePrompt =
		!snapshot?.options.pending &&
		(kind === "mobile-money" ||
			(kind === "saved" &&
				snapshot?.attempt?.type === "mobile_money" &&
				snapshot.attempt.stage === "awaiting_approval"));
	return {
		phonePrompt,
		text: phonePrompt
			? checkoutApproveText(phone)
			: "We're waiting for payment confirmation.",
	};
}

/** Subscriptions carry a recurring-charge mandate; one-off payments have no default terms. */
export function checkoutTermsText(
	mode: CheckoutMode,
	merchantName: string | undefined,
): string | null {
	return mode === "subscription"
		? `By subscribing, you authorize ${merchantName ?? CHECKOUT_DEFAULTS.unnamedMerchant} to charge you according to their terms until you cancel.`
		: null;
}

/** The discount block sits before the first emphasised (total) row, or after every row when none is. */
export function checkoutDiscountRowIndex<Node>(
	summary: readonly CheckoutSummaryRow<Node>[],
): number {
	const totalIndex = summary.findIndex((row) => row.emphasis);
	return totalIndex === -1 ? summary.length : totalIndex;
}

/** Converts minor units to major units for display using the currency's ISO exponent. */
export function checkoutMajorAmount(amount: number, currency: string): number {
	const digits = currencyExponent(currency);
	return digits === 0 ? amount : amount / 10 ** digits;
}

/** Number format displaying a currency code alongside its standard fraction digits. */
export function checkoutCurrencyFormat(currency: string): AnimatedNumberFormat {
	const digits = currencyExponent(currency);
	return {
		style: "currency",
		currency,
		currencyDisplay: "code",
		minimumFractionDigits: digits,
		maximumFractionDigits: digits,
	};
}

export type CheckoutTotalsDisplay<Node = string> = {
	format: AnimatedNumberFormat;
	price: number;
	total: number;
	items: CheckoutLineItem<Node | string>[];
	summary: CheckoutSummaryRow<string>[];
	title: string;
};

export type CheckoutLineItemImages<Node> = Readonly<Record<string, Node>>;

/** Derives server-authoritative order display values from a client totals snapshot; `images` only adds pictures keyed by price id. */
export function checkoutTotalsDisplay<Node = string>(
	totals: CheckoutSessionTotals,
	images?: CheckoutLineItemImages<Node>,
): CheckoutTotalsDisplay<Node> {
	const { currency } = totals;
	const major = (minor: number) => checkoutMajorAmount(minor, currency);
	const items: CheckoutLineItem<Node | string>[] = (totals.lineItems ?? []).map(
		(line) => {
			const image = line.priceId ? images?.[line.priceId] : undefined;
			const item: CheckoutLineItem<Node | string> = {
				name: line.description,
				quantity: line.quantity,
				amount: major(line.amount),
			};
			if (image !== undefined) item.image = image;
			return item;
		},
	);
	const summary: CheckoutSummaryRow<string>[] = [
		{ label: "Subtotal", value: major(totals.subtotal) },
	];
	if (totals.discount > 0) {
		summary.push({
			label: CHECKOUT_DEFAULTS.discountRowLabel,
			value: -major(totals.discount),
		});
	}
	if (totals.tax > 0) {
		summary.push({ label: "Tax", value: major(totals.tax) });
	}
	summary.push({ label: "Total", value: major(totals.total), emphasis: true });
	const total = major(totals.total);
	return {
		format: checkoutCurrencyFormat(currency),
		price: total,
		total,
		items,
		summary,
		title:
			totals.lineItems?.length === 1 && totals.lineItems[0]
				? totals.lineItems[0].description
				: CHECKOUT_DEFAULTS.orderTitle,
	};
}

export type CheckoutOrderView<Node = string> =
	| { status: "props" }
	| { status: "loading" }
	| { status: "failed" }
	| { status: "server"; display: CheckoutTotalsDisplay<Node> };

/** Picks Checkout's order values: the host's props without a client, otherwise only the totals the server sent. */
export function checkoutOrderView<Node = string>(
	hasClient: boolean,
	optionsStatus: CheckoutOptionsStatus | undefined,
	totals: CheckoutSessionTotals | null | undefined,
	images?: CheckoutLineItemImages<Node>,
): CheckoutOrderView<Node> {
	if (!hasClient) return { status: "props" };
	if (totals) {
		return { status: "server", display: checkoutTotalsDisplay(totals, images) };
	}
	return optionsStatus === undefined || optionsStatus === "loading"
		? { status: "loading" }
		: { status: "failed" };
}

/** True when keyboard focus is on nothing, on `<body>`, or inside `form`, so the receipt heading should take it. */
export function checkoutFocusLost(form: Element | null): boolean {
	if (typeof document === "undefined") return false;
	const active = document.activeElement;
	return (
		active === null ||
		active === document.body ||
		(form?.contains(active) ?? false)
	);
}

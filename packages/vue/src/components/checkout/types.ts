import type {
	AnimatedNumberFormat,
	CheckoutDiscount as CoreCheckoutDiscount,
	CheckoutDiscountStatus,
	CheckoutLineItem as CoreCheckoutLineItem,
	CheckoutMerchant as CoreCheckoutMerchant,
	CheckoutMode,
	CheckoutNetwork as CoreCheckoutNetwork,
	CheckoutNotice as CoreCheckoutNotice,
	CheckoutPayment,
	CheckoutPaymentMethod as CoreCheckoutPaymentMethod,
	CheckoutProduct as CoreCheckoutProduct,
	CheckoutStatus,
	CheckoutSummaryRow as CoreCheckoutSummaryRow,
	PrepaidCreditsLabels as CorePrepaidCreditsLabels,
	PrepaidCreditsStatus,
	PrepaidCreditsTopUp as CorePrepaidCreditsTopUp,
	PrepaidCreditsTopUpRequest,
	PrepaidCreditsTopUpStatus,
} from "@senly/billing-core";
import type { VNodeChild } from "vue";

export type {
	CheckoutDiscountStatus,
	CheckoutMode,
	CheckoutPayment,
	CheckoutStatus,
	PrepaidCreditsStatus,
	PrepaidCreditsTopUpRequest,
	PrepaidCreditsTopUpStatus,
};

export type CheckoutMerchant = CoreCheckoutMerchant<VNodeChild>;
export type CheckoutProduct = CoreCheckoutProduct<VNodeChild>;
export type CheckoutLineItem = CoreCheckoutLineItem<VNodeChild>;
export type CheckoutSummaryRow = CoreCheckoutSummaryRow<VNodeChild>;
export type CheckoutDiscount = CoreCheckoutDiscount<VNodeChild>;
export type CheckoutNotice = CoreCheckoutNotice<VNodeChild>;
export type CheckoutNetwork = CoreCheckoutNetwork<VNodeChild>;
export type CheckoutPaymentMethod = CoreCheckoutPaymentMethod<VNodeChild>;

/**
 * Value/change pairs work as in React: a passed prop (`email`, `firstName`, `lastName`, `phoneNumber`,
 * `paymentMethod`, `network`, `discountCode`, `discountOpen`) is only changed by the parent, which hears
 * `update:<prop>` and `<prop>-change` (so `v-model:<prop>` works); unpassed, `default*` seeds internal state.
 * `onBack`, `onApplyDiscount`, `onRemoveDiscount` and `onRetry` are props so their controls
 * render only when a listener is bound (`@back`, `@apply-discount`, ...).
 */
export interface CheckoutProps {
	merchant: CheckoutMerchant;
	onBack?: () => void;
	backLabel?: string;
	product: CheckoutProduct;
	mode?: CheckoutMode;
	price: VNodeChild;
	priceNote?: VNodeChild;
	items?: CheckoutLineItem[];
	summary?: CheckoutSummaryRow[];
	total: VNodeChild;
	features?: VNodeChild[];
	discount?: CheckoutDiscount;
	onApplyDiscount?: (code: string) => void;
	onRemoveDiscount?: () => void;
	discountStatus?: CheckoutDiscountStatus;
	discountError?: VNodeChild;
	discountCode?: string;
	defaultDiscountCode?: string;
	discountOpen?: boolean;
	discountAppliedMessage?: string;
	discountRemovedMessage?: string;
	discountLabel?: VNodeChild;
	discountRowLabel?: VNodeChild;
	discountPlaceholder?: string;
	applyLabel?: VNodeChild;
	notice?: CheckoutNotice;
	status?: CheckoutStatus;
	email?: string;
	defaultEmail?: string;
	emailLabel?: VNodeChild;
	emailPlaceholder?: string;
	firstName?: string;
	defaultFirstName?: string;
	firstNameLabel?: VNodeChild;
	lastName?: string;
	defaultLastName?: string;
	lastNameLabel?: VNodeChild;
	phoneNumber?: string;
	defaultPhoneNumber?: string;
	phoneLabel?: VNodeChild;
	phonePlaceholder?: string;
	paymentMethods?: CheckoutPaymentMethod[];
	paymentMethod?: string;
	defaultPaymentMethod?: string;
	network?: string;
	defaultNetwork?: string;
	networkLabel?: VNodeChild;
	allowBusiness?: boolean;
	businessLabel?: VNodeChild;
	payLabel?: VNodeChild;
	processingLabel?: VNodeChild;
	pendingLabel?: VNodeChild;
	paidLabel?: VNodeChild;
	error?: VNodeChild;
	retryLabel?: VNodeChild;
	onRetry?: () => void;
	successTitle?: VNodeChild;
	successDescription?: VNodeChild;
	amountPaidLabel?: VNodeChild;
	paymentMethodLabel?: VNodeChild;
	reference?: VNodeChild;
	continueLabel?: VNodeChild;
	emailRequiredMessage?: string;
	emailInvalidMessage?: string;
	firstNameRequiredMessage?: string;
	lastNameRequiredMessage?: string;
	requiredMessage?: string;
	invalidMessage?: string;
	kenyanPhoneMessage?: string;
	terms?: VNodeChild;
	footer?: VNodeChild;
	contactHeading?: VNodeChild;
	paymentHeading?: VNodeChild;
	format?: AnimatedNumberFormat;
	locales?: string;
}

export type PrepaidCreditsTopUp = CorePrepaidCreditsTopUp<VNodeChild>;
export type PrepaidCreditsLabels = CorePrepaidCreditsLabels<VNodeChild>;

/**
 * `network` and `phoneNumber` work as in React: passed, only the parent changes them (it hears `update:<prop>`
 * and `<prop>-change`, so `v-model:<prop>` works); unpassed, `defaultNetwork` / `defaultPhoneNumber` seed internal state.
 * `onRetry` is a prop so the retry link can fall back to resending the last request when unbound.
 */
export interface PrepaidCreditsProps {
	balance: number;
	/** What the meter measures the balance against, e.g. average monthly spend. Hides the meter when unset. */
	baseline?: number;
	dailyUsage?: number;
	/** Balance at or below which the card turns amber. Defaults to 20% of `baseline`. */
	lowBalanceThreshold?: number;
	presets?: number[];
	/** Starting amount; a preset value selects that preset, anything else fills the custom field. */
	defaultAmount?: number;
	minAmount?: number;
	maxAmount?: number;
	networks?: CheckoutNetwork[];
	network?: string;
	defaultNetwork?: string;
	phoneNumber?: string;
	defaultPhoneNumber?: string;
	status?: PrepaidCreditsStatus;
	/** Called by the retry link after a failure; without it the last request is sent again. */
	onRetry?: () => void;
	/** Failure message; defaults to `labels.failed`. */
	error?: VNodeChild;
	reference?: string;
	/** Recent top-ups, newest first. Omit to hide the list. */
	history?: PrepaidCreditsTopUp[];
	format?: AnimatedNumberFormat;
	locales?: string;
	labels?: Partial<PrepaidCreditsLabels>;
}

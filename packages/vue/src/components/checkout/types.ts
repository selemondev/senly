import type {
	AnimatedNumberFormat,
	CheckoutClient,
	CheckoutDiscount as CoreCheckoutDiscount,
	CheckoutDiscountStatus,
	CheckoutLineItem as CoreCheckoutLineItem,
	CheckoutLineItemImages,
	CheckoutMerchant as CoreCheckoutMerchant,
	CheckoutMode,
	CheckoutNetwork as CoreCheckoutNetwork,
	CheckoutNotice as CoreCheckoutNotice,
	CheckoutPayment,
	CheckoutPaymentMethod as CoreCheckoutPaymentMethod,
	CheckoutProduct as CoreCheckoutProduct,
	CheckoutSavedMethod as CoreCheckoutSavedMethod,
	CheckoutStatus,
	CheckoutSummaryRow as CoreCheckoutSummaryRow,
	PrepaidCreditsLabels as CorePrepaidCreditsLabels,
	PrepaidCreditsStatus,
	PrepaidCreditsTopUp as CorePrepaidCreditsTopUp,
	PrepaidCreditsTopUpRequest,
	PrepaidCreditsTopUpStatus,
	StablecoinFamilyClient,
	StablecoinFundingLinks,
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
export type CheckoutSavedMethod = CoreCheckoutSavedMethod<VNodeChild>;

type CheckoutOrderProps =
	| {
			/** Reads the order totals, payment methods and the payment attempt from the server; Checkout shows a loading state until the totals arrive. */
			client: CheckoutClient;
			merchant?: CheckoutMerchant;
			/** Defaults to the order's one line item, or "Order summary" for several. */
			product?: CheckoutProduct;
			/** Ignored with `client`: Checkout shows only the server's totals. */
			price?: VNodeChild;
			/** Ignored with `client`: Checkout shows only the server's totals. */
			total?: VNodeChild;
			/** Pictures for the server's line items, keyed by price id; they never carry an amount. */
			lineItemImages?: CheckoutLineItemImages<VNodeChild>;
	  }
	| {
			client?: undefined;
			merchant: CheckoutMerchant;
			product: CheckoutProduct;
			price: VNodeChild;
			total: VNodeChild;
			lineItemImages?: undefined;
	  };

/**
 * Controlled props change only through `update:<prop>` and `<prop>-change` (`v-model:<prop>`); `default*` props seed them.
 * `onBack`, `onApplyDiscount`, `onRemoveDiscount` and `onRetry` render their controls only when bound.
 */
export type CheckoutProps = CheckoutOrderProps & {
	onBack?: () => void;
	backLabel?: string;
	mode?: CheckoutMode;
	priceNote?: VNodeChild;
	items?: CheckoutLineItem[];
	summary?: CheckoutSummaryRow[];
	features?: VNodeChild[];
	/** With `client`, `amount` is not shown; the server's Discount row shows the amount. */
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
	/** Saved chargeable methods shown ahead of new payment methods. */
	savedMethods?: readonly CheckoutSavedMethod[];
	paymentMethod?: string;
	defaultPaymentMethod?: string;
	network?: string;
	defaultNetwork?: string;
	networkLabel?: VNodeChild;
	allowBusiness?: boolean;
	businessLabel?: VNodeChild;
	payLabel?: VNodeChild;
	processingLabel?: VNodeChild;
	/** When the payment stops waiting for approval on the phone prompt, as an ISO 8601 time; shows a countdown while `status` is `processing`. A `client` reads it from the payment attempt. */
	promptExpiresAt?: string;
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
	nonce?: string;
	/** Wallet entries per address family; without them stablecoins are paid by sending only. */
	wallets?: readonly StablecoinFamilyClient[];
	/** Check the connected EVM browser wallet's token balance before payment. Defaults to false. */
	checkWalletBalance?: boolean;
	/** HTTPS funding pages keyed by network ID and a built-in token symbol or exact asset ID. */
	fundingLinks?: StablecoinFundingLinks;
	/** Called after the session currency changes, so the host can show totals in it. */
	onCurrencyChange?: (currency: string) => void;
	currencySwitchErrorMessage?: string;
};

export type PrepaidCreditsTopUp = CorePrepaidCreditsTopUp<VNodeChild>;
export type PrepaidCreditsLabels = CorePrepaidCreditsLabels<VNodeChild>;

/**
 * `network` and `phoneNumber` change only through `update:<prop>` and `<prop>-change` (`v-model:<prop>`); `default*` props seed them.
 */
export interface PrepaidCreditsProps {
	balance: number;
	/** Amount the meter measures the balance against, e.g. average monthly spend. Unset hides the meter. */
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
	/** ISO 4217 currency code; when set, amounts are minor units formatted with `formatMoney`. */
	currency?: string;
	format?: AnimatedNumberFormat;
	locales?: string;
	labels?: Partial<PrepaidCreditsLabels>;
}

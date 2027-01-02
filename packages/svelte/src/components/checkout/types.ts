import type {
	AnimatedNumberFormat,
	CheckoutDiscount as CoreCheckoutDiscount,
	CheckoutDiscountStatus,
	CheckoutClient,
	CheckoutLineItemImages,
	StablecoinFamilyClient,
	StablecoinFundingLinks,
	CheckoutLineItem as CoreCheckoutLineItem,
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
} from "@senly/billing-core";

import type { RenderableNode } from "../../internal/RenderNode.svelte";

export type {
	CheckoutDiscountStatus,
	CheckoutMode,
	CheckoutPayment,
	CheckoutStatus,
	PrepaidCreditsStatus,
	PrepaidCreditsTopUpRequest,
	PrepaidCreditsTopUpStatus,
};

export type CheckoutMerchant = CoreCheckoutMerchant<RenderableNode>;
export type CheckoutProduct = CoreCheckoutProduct<RenderableNode>;
export type CheckoutLineItem = CoreCheckoutLineItem<RenderableNode>;
export type CheckoutSummaryRow = CoreCheckoutSummaryRow<RenderableNode>;
export type CheckoutDiscount = CoreCheckoutDiscount<RenderableNode>;
export type CheckoutNotice = CoreCheckoutNotice<RenderableNode>;
export type CheckoutNetwork = CoreCheckoutNetwork<RenderableNode>;
export type CheckoutPaymentMethod = CoreCheckoutPaymentMethod<RenderableNode>;
export type CheckoutSavedMethod = CoreCheckoutSavedMethod<RenderableNode>;

type CheckoutOrderProps =
	| {
			/** Reads the order totals, payment methods and the payment attempt from the server; Checkout shows a loading state until the totals arrive. */
			client: CheckoutClient;
			merchant?: CheckoutMerchant;
			/** Defaults to the order's one line item, or "Order summary" for several. */
			product?: CheckoutProduct;
			/** Ignored with `client`: Checkout shows only the server's totals. */
			price?: RenderableNode;
			/** Ignored with `client`: Checkout shows only the server's totals. */
			total?: RenderableNode;
			/** Pictures for the server's line items, keyed by price id; they never carry an amount. */
			lineItemImages?: CheckoutLineItemImages<RenderableNode>;
	  }
	| {
			client?: undefined;
			merchant: CheckoutMerchant;
			product: CheckoutProduct;
			price: RenderableNode;
			total: RenderableNode;
			lineItemImages?: undefined;
	  };

export type CheckoutProps = CheckoutOrderProps & {
	onBack?: () => void;
	backLabel?: string;
	mode?: CheckoutMode;
	priceNote?: RenderableNode;
	items?: CheckoutLineItem[];
	summary?: CheckoutSummaryRow[];
	features?: RenderableNode[];
	/** With `client`, `amount` is not shown; the server's Discount row shows the amount. */
	discount?: CheckoutDiscount;
	onApplyDiscount?: (code: string) => void;
	onRemoveDiscount?: () => void;
	discountStatus?: CheckoutDiscountStatus;
	discountError?: RenderableNode;
	discountCode?: string;
	defaultDiscountCode?: string;
	onDiscountCodeChange?: (code: string) => void;
	discountOpen?: boolean;
	onDiscountOpenChange?: (open: boolean) => void;
	discountAppliedMessage?: string;
	discountRemovedMessage?: string;
	discountLabel?: RenderableNode;
	discountRowLabel?: RenderableNode;
	discountPlaceholder?: string;
	applyLabel?: RenderableNode;
	notice?: CheckoutNotice;
	status?: CheckoutStatus;
	email?: string;
	defaultEmail?: string;
	onEmailChange?: (email: string) => void;
	emailLabel?: RenderableNode;
	emailPlaceholder?: string;
	firstName?: string;
	defaultFirstName?: string;
	onFirstNameChange?: (firstName: string) => void;
	firstNameLabel?: RenderableNode;
	lastName?: string;
	defaultLastName?: string;
	onLastNameChange?: (lastName: string) => void;
	lastNameLabel?: RenderableNode;
	phoneNumber?: string;
	defaultPhoneNumber?: string;
	onPhoneNumberChange?: (phoneNumber: string) => void;
	phoneLabel?: RenderableNode;
	phonePlaceholder?: string;
	paymentMethods?: CheckoutPaymentMethod[];
	/** Saved chargeable methods shown ahead of new payment methods. */
	savedMethods?: readonly CheckoutSavedMethod[];
	paymentMethod?: string;
	defaultPaymentMethod?: string;
	onPaymentMethodChange?: (id: string) => void;
	network?: string;
	defaultNetwork?: string;
	onNetworkChange?: (id: string) => void;
	networkLabel?: RenderableNode;
	allowBusiness?: boolean;
	businessLabel?: RenderableNode;
	payLabel?: RenderableNode;
	onPay?: (payment: CheckoutPayment) => void;
	processingLabel?: RenderableNode;
	/** When the payment stops waiting for approval on the phone prompt, as an ISO 8601 time; shows a countdown while `status` is `processing`. A `client` reads it from the payment attempt. */
	promptExpiresAt?: string;
	pendingLabel?: RenderableNode;
	paidLabel?: RenderableNode;
	error?: RenderableNode;
	retryLabel?: RenderableNode;
	onRetry?: () => void;
	successTitle?: RenderableNode;
	successDescription?: RenderableNode;
	amountPaidLabel?: RenderableNode;
	paymentMethodLabel?: RenderableNode;
	reference?: RenderableNode;
	continueLabel?: RenderableNode;
	onContinue?: () => void;
	emailRequiredMessage?: string;
	emailInvalidMessage?: string;
	firstNameRequiredMessage?: string;
	lastNameRequiredMessage?: string;
	requiredMessage?: string;
	invalidMessage?: string;
	kenyanPhoneMessage?: string;
	terms?: RenderableNode;
	footer?: RenderableNode;
	contactHeading?: RenderableNode;
	paymentHeading?: RenderableNode;
	format?: AnimatedNumberFormat;
	locales?: string;
	nonce?: string;
	class?: string;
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

export type PrepaidCreditsTopUp = CorePrepaidCreditsTopUp<RenderableNode>;
export type PrepaidCreditsLabels = CorePrepaidCreditsLabels<RenderableNode>;

export type PrepaidCreditsProps = {
	balance: number;
	/** Amount the meter measures the balance against, e.g. average monthly spend. Unset hides the meter. */
	baseline?: number;
	dailyUsage?: number;
	/** Balance at or below which the card turns amber. Defaults to 20% of `baseline`. */
	lowBalanceThreshold?: number;
	presets?: number[];
	/** Starting amount; a preset value selects that preset, anything else fills the custom field. */
	defaultAmount?: number;
	onAmountChange?: (amount: number | null) => void;
	minAmount?: number;
	maxAmount?: number;
	networks?: CheckoutNetwork[];
	network?: string;
	defaultNetwork?: string;
	onNetworkChange?: (network: string) => void;
	phoneNumber?: string;
	defaultPhoneNumber?: string;
	onPhoneNumberChange?: (phoneNumber: string) => void;
	status?: PrepaidCreditsStatus;
	onTopUp?: (request: PrepaidCreditsTopUpRequest) => void;
	/** Called by the retry link after a failure; without it the last request is sent again. */
	onRetry?: () => void;
	/** Called from the success view. */
	onDone?: () => void;
	/** Failure message; defaults to `labels.failed`. */
	error?: RenderableNode;
	reference?: string;
	/** Recent top-ups, newest first. Omit to hide the list. */
	history?: PrepaidCreditsTopUp[];
	/** ISO 4217 currency code; when set, amounts are minor units formatted with `formatMoney`. */
	currency?: string;
	format?: AnimatedNumberFormat;
	locales?: string;
	labels?: Partial<PrepaidCreditsLabels>;
	class?: string;
};

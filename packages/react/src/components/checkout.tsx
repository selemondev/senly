"use client";

import {
	CHECKOUT_DEFAULTS,
	type CheckoutDiscount as CoreCheckoutDiscount,
	type CheckoutDiscountStatus,
	type CheckoutClient,
	type CheckoutLineItemImages,
	type CheckoutClientSnapshot,
	type CheckoutPayInput,
	checkoutMethodLabel,
	type CheckoutPaymentOption,
	checkoutApproveText,
	checkoutClockOffset,
	checkoutPromptWait,
	type CheckoutPromptWait,
	type CheckoutMobileMoneyChannel,
	checkoutPaybillAmount,
	checkoutDiscountRowIndex,
	checkoutFocusLost,
	type CheckoutFieldErrors,
	type CheckoutLineItem as CoreCheckoutLineItem,
	type CheckoutMerchant as CoreCheckoutMerchant,
	type CheckoutMode,
	type CheckoutNetwork as CoreCheckoutNetwork,
	type CheckoutNotice as CoreCheckoutNotice,
	type CheckoutPayment,
	checkoutPayment,
	type CheckoutPaymentMethod as CoreCheckoutPaymentMethod,
	type CheckoutSavedMethod as CoreCheckoutSavedMethod,
	checkoutFlowMachine,
	type CheckoutProduct as CoreCheckoutProduct,
	type CheckoutStatus,
	type CheckoutSummaryRow as CoreCheckoutSummaryRow,
	checkoutTermsText,
	checkoutOrderView,
	defaultCheckoutPaymentMethods,
	fill,
	formatCheckoutAmount,
	formatCountdown,
	hasCheckoutFieldErrors,
	NO_CHECKOUT_FIELD_ERRORS,
	PAYMENT_FLOW_STATUS_EVENT,
	paymentFlowView,
	isAbortError,
	isSafeHref,
	savedCheckoutPaymentMethods,
	selectCheckoutOption,
	stablecoinAssetLogo,
	type StablecoinFamilyClient,
	type PayWithReferenceView,
	validateCheckoutFields,
} from "@senly/billing-core";
import { cn } from "@senly/ui/react";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/react/select";
import type { CSSProperties, FormEvent, ReactNode } from "react";
import {
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";

import { AnimatedNumber, type AnimatedNumberFormat } from "./animated-number";
import { useControllable } from "./internal/controllable";
import { useMachineActor } from "./internal/machine-actor";
import { DEFAULT_NETWORKS } from "./internal/mobile-money";
import { CopyButton } from "./internal/stablecoin/copy-button";
import { LogoMark } from "./internal/stablecoin/logo";
import {
	StablecoinPayment,
	type StablecoinReceipt,
} from "./internal/stablecoin/stablecoin-payment";

export {
	createCheckoutClient,
	createHttpCheckoutTransport,
} from "@senly/billing-core";
export type {
	CheckoutAttemptView,
	CheckoutClient,
	CheckoutClientSnapshot,
	CheckoutFetch,
	CheckoutNextAction,
	CheckoutPayInput,
	CheckoutPayResult,
	CheckoutPaymentOption,
	CheckoutPaymentSelection,
	CheckoutLineItemImages,
	CheckoutSessionLineItemSummary,
	CheckoutSessionTotals,
	CheckoutTokenKind,
	CheckoutTransport,
	CreateCheckoutClientInput,
	CreateHttpCheckoutTransportInput,
	MobileMoneyAttemptStage,
	MobileMoneyAttemptView,
	MobileMoneyNetworkOption,
	PayWithReferenceView,
	StablecoinAssetOption,
	StablecoinAttemptStage,
	StablecoinAttemptView,
	StablecoinFamilyClient,
	StablecoinNetworkOption,
	WalletAppLinkInput,
	WalletConnectInput,
	WalletConnector,
	WalletConnectorErrorCode,
	WalletDeepLink,
	WalletEnsureNetworkInput,
	WalletInfo,
	WalletNetwork,
	WalletPairing,
	WalletSendInput,
	WalletSendResult,
	WalletSession,
	WalletStepCopy,
	WalletVia,
	WalletWatchEvent,
} from "@senly/billing-core";

export type {
	CheckoutDiscountStatus,
	CheckoutMode,
	CheckoutPayment,
	CheckoutStatus,
};

export type CheckoutMerchant = CoreCheckoutMerchant<ReactNode>;
export type CheckoutProduct = CoreCheckoutProduct<ReactNode>;
export type CheckoutLineItem = CoreCheckoutLineItem<ReactNode>;
export type CheckoutSummaryRow = CoreCheckoutSummaryRow<ReactNode>;
export type CheckoutDiscount = CoreCheckoutDiscount<ReactNode>;
export type CheckoutNotice = CoreCheckoutNotice<ReactNode>;
export type CheckoutNetwork = CoreCheckoutNetwork<ReactNode>;
export type CheckoutPaymentMethod = CoreCheckoutPaymentMethod<ReactNode>;
export type CheckoutSavedMethod = CoreCheckoutSavedMethod<ReactNode>;

type CheckoutOrderProps =
	| {
			/** Reads the order totals, payment methods and the payment attempt from the server; Checkout shows a loading state until the totals arrive. */
			client: CheckoutClient;
			merchant?: CheckoutMerchant;
			/** Defaults to the order's one line item, or "Order summary" for several. */
			product?: CheckoutProduct;
			/** Ignored with `client`: Checkout shows only the server's totals. */
			price?: ReactNode | number;
			/** Ignored with `client`: Checkout shows only the server's totals. */
			total?: ReactNode | number;
			/** Pictures for the server's line items, keyed by price id; they never carry an amount. */
			lineItemImages?: CheckoutLineItemImages<ReactNode>;
	  }
	| {
			client?: undefined;
			merchant: CheckoutMerchant;
			product: CheckoutProduct;
			price: ReactNode | number;
			total: ReactNode | number;
			lineItemImages?: undefined;
	  };

export type CheckoutProps = CheckoutOrderProps & {
	onBack?: () => void;
	backLabel?: string;
	mode?: CheckoutMode;
	priceNote?: ReactNode;
	items?: CheckoutLineItem[];
	summary?: CheckoutSummaryRow[];
	features?: ReactNode[];
	/** With `client`, `amount` is not shown; the server's Discount row shows the amount. */
	discount?: CheckoutDiscount;
	onApplyDiscount?: (code: string) => void;
	onRemoveDiscount?: () => void;
	discountStatus?: CheckoutDiscountStatus;
	discountError?: ReactNode;
	discountCode?: string;
	defaultDiscountCode?: string;
	onDiscountCodeChange?: (code: string) => void;
	discountOpen?: boolean;
	onDiscountOpenChange?: (open: boolean) => void;
	discountAppliedMessage?: string;
	discountRemovedMessage?: string;
	discountLabel?: ReactNode;
	discountRowLabel?: ReactNode;
	discountPlaceholder?: string;
	applyLabel?: ReactNode;
	notice?: CheckoutNotice;
	status?: CheckoutStatus;
	email?: string;
	defaultEmail?: string;
	onEmailChange?: (email: string) => void;
	emailLabel?: ReactNode;
	emailPlaceholder?: string;
	firstName?: string;
	defaultFirstName?: string;
	onFirstNameChange?: (firstName: string) => void;
	firstNameLabel?: ReactNode;
	lastName?: string;
	defaultLastName?: string;
	onLastNameChange?: (lastName: string) => void;
	lastNameLabel?: ReactNode;
	phoneNumber?: string;
	defaultPhoneNumber?: string;
	onPhoneNumberChange?: (phoneNumber: string) => void;
	phoneLabel?: ReactNode;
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
	networkLabel?: ReactNode;
	allowBusiness?: boolean;
	businessLabel?: ReactNode;
	payLabel?: ReactNode;
	onPay?: (payment: CheckoutPayment) => void;
	processingLabel?: ReactNode;
	/** When the payment stops waiting for approval on the phone prompt, as an ISO 8601 time; shows a countdown while `status` is `processing`. A `client` reads it from the payment attempt. */
	promptExpiresAt?: string;
	pendingLabel?: ReactNode;
	paidLabel?: ReactNode;
	error?: ReactNode;
	retryLabel?: ReactNode;
	onRetry?: () => void;
	successTitle?: ReactNode;
	successDescription?: ReactNode;
	amountPaidLabel?: ReactNode;
	paymentMethodLabel?: ReactNode;
	reference?: ReactNode;
	continueLabel?: ReactNode;
	onContinue?: () => void;
	emailRequiredMessage?: string;
	emailInvalidMessage?: string;
	firstNameRequiredMessage?: string;
	lastNameRequiredMessage?: string;
	requiredMessage?: string;
	invalidMessage?: string;
	kenyanPhoneMessage?: string;
	terms?: ReactNode;
	footer?: ReactNode;
	contactHeading?: ReactNode;
	paymentHeading?: ReactNode;
	format?: AnimatedNumberFormat;
	locales?: string;
	nonce?: string;
	className?: string;
	/** Wallet entries per address family; without them stablecoins are paid by sending only. */
	wallets?: readonly StablecoinFamilyClient[];
	/** Called after the session currency changes, so the host can show totals in it. */
	onCurrencyChange?: (currency: string) => void;
	currencySwitchErrorMessage?: string;
};

function newIdempotencyKey(): string {
	return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
}

const METHOD_COLLAPSE_MS = 400;

function MethodCollapse({
	open,
	children,
}: {
	open: boolean;
	children: ReactNode;
}) {
	const [mounted, setMounted] = useState(open);
	const [expanded, setExpanded] = useState(open);
	useEffect(() => {
		if (open) {
			setMounted(true);
			const frame = requestAnimationFrame(() => setExpanded(true));
			return () => cancelAnimationFrame(frame);
		}
		setExpanded(false);
		const timer = window.setTimeout(
			() => setMounted(false),
			METHOD_COLLAPSE_MS,
		);
		return () => window.clearTimeout(timer);
	}, [open]);
	if (!open && !mounted) return null;
	return (
		<div
			className="senly-checkout__collapse"
			data-open={expanded ? "" : undefined}
			inert={!open}
		>
			<div className="senly-checkout__collapse-inner">{children}</div>
		</div>
	);
}

function CheckIcon() {
	return (
		<svg
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			focusable="false"
		>
			<path d="M3.75 8.25l2.75 2.75 5.75-6" pathLength={1} />
		</svg>
	);
}

function BackIcon() {
	return (
		<svg
			viewBox="0 0 16 16"
			width="16"
			height="16"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			focusable="false"
		>
			<path d="M12.75 8H3.5M7.5 4 3.5 8l4 4" />
		</svg>
	);
}

function InfoIcon() {
	return (
		<svg
			viewBox="0 0 16 16"
			width="16"
			height="16"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			aria-hidden="true"
			focusable="false"
		>
			<circle cx="8" cy="8" r="6.25" />
			<path d="M8 7.25v3.75M8 4.9v.15" />
		</svg>
	);
}

function CloseIcon() {
	return (
		<svg
			viewBox="0 0 16 16"
			width="10"
			height="10"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.75"
			strokeLinecap="round"
			aria-hidden="true"
			focusable="false"
		>
			<path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
		</svg>
	);
}

function PhoneIcon() {
	return (
		<svg
			viewBox="0 0 16 16"
			width="16"
			height="16"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			focusable="false"
		>
			<rect x="4.25" y="1.75" width="7.5" height="12.5" rx="1.75" />
			<path d="M7.25 11.5h1.5" />
		</svg>
	);
}

function TagIcon() {
	return (
		<svg
			viewBox="0 0 16 16"
			width="12"
			height="12"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			focusable="false"
		>
			<path d="M2.25 8.4V3.25a1 1 0 0 1 1-1H8.4a1 1 0 0 1 .7.3l4.6 4.6a1 1 0 0 1 0 1.4l-5.15 5.15a1 1 0 0 1-1.4 0l-4.6-4.6a1 1 0 0 1-.3-.7Z" />
			<circle cx="5.5" cy="5.5" r="0.9" fill="currentColor" stroke="none" />
		</svg>
	);
}

function PayIcon() {
	return (
		<>
			<svg
				className="senly-checkout__pay-ring"
				viewBox="0 0 16 16"
				fill="none"
				stroke="currentColor"
				strokeWidth="1"
				strokeLinecap="round"
				aria-hidden="true"
				focusable="false"
			>
				<circle className="senly-checkout__pay-arc" cx="8" cy="8" r="7" />
			</svg>
			<svg
				className="senly-checkout__pay-tick"
				viewBox="0 0 16 16"
				fill="none"
				stroke="currentColor"
				strokeWidth="1"
				strokeLinecap="round"
				strokeLinejoin="round"
				aria-hidden="true"
				focusable="false"
			>
				<path
					className="senly-checkout__pay-check"
					d="M5.25 8.25l1.9 1.9 3.6-3.9"
				/>
			</svg>
		</>
	);
}

const DEFAULT_PAYMENT_METHODS: CheckoutPaymentMethod[] =
	defaultCheckoutPaymentMethods(DEFAULT_NETWORKS);

const NO_WALLETS: readonly StablecoinFamilyClient[] = [];

const subscribeNothing = () => () => undefined;

const noSnapshot = (): CheckoutClientSnapshot | null => null;

function usePaybillCountdown(view: PayWithReferenceView | null): string | null {
	const [now, setNow] = useState(() => Date.now());
	const skew = useMemo(
		() => (view ? Date.parse(view.serverTime) - Date.now() : 0),
		[view?.reference, view?.serverTime],
	);
	useEffect(() => {
		if (!view) return;
		setNow(Date.now());
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, [view]);
	if (!view) return null;
	return formatCountdown(Date.parse(view.expiresAt) - (now + skew));
}

function usePromptWait(
	expiresAt: string | null,
	serverTime: string | null,
): CheckoutPromptWait | null {
	const [now, setNow] = useState(() => Date.now());
	const clockOffsetMs = useMemo(
		() => checkoutClockOffset(serverTime, Date.now()),
		[serverTime],
	);
	useEffect(() => {
		if (expiresAt === null) return;
		setNow(Date.now());
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, [expiresAt]);
	return expiresAt === null
		? null
		: checkoutPromptWait({ expiresAt, clockOffsetMs, now });
}

function PaybillInstructions({
	view,
	onSwitchToPrompt,
}: {
	view: PayWithReferenceView;
	onSwitchToPrompt: () => void;
}) {
	const C = CHECKOUT_DEFAULTS;
	const countdown = usePaybillCountdown(view);
	const amount = formatCheckoutAmount(view.amount, view.currency);
	const rows = [
		{
			label: C.paybillNumberLabel,
			value: view.account,
			copy: view.account,
			name: C.copyPaybillNumberName,
			copied: C.paybillNumberCopiedMessage,
		},
		{
			label: C.accountNumberLabel,
			value: view.reference,
			copy: view.reference,
			name: C.copyAccountNumberName,
			copied: C.accountNumberCopiedMessage,
		},
		{
			label: C.amountLabel,
			value: amount,
			copy: checkoutPaybillAmount(view.amount, view.currency),
			name: C.copyAmountName,
			copied: C.amountCopiedMessage,
		},
	];
	return (
		<div className="senly-checkout__paybill">
			<div className="senly-checkout__paybill-head">
				<p className="senly-checkout__paybill-title">
					{fill(C.paybillTitle, { amount })}
				</p>
				{countdown !== null ? (
					<p className="senly-checkout__pill senly-checkout__paybill-countdown">
						{fill(C.paybillValidFor, { time: countdown })}
					</p>
				) : null}
			</div>
			<dl className="senly-checkout__stablecoin-rows">
				{rows.map((row) => (
					<div key={row.label} className="senly-checkout__stablecoin-row">
						<dt>{row.label}</dt>
						<dd>
							<span className="senly-checkout__stablecoin-value" translate="no">
								{row.value}
							</span>
							<CopyButton
								value={row.copy}
								label={C.copyLabel}
								copiedLabel={row.copied}
								accessibleName={row.name}
								variant="icon"
							/>
						</dd>
					</div>
				))}
			</dl>
			<p className="senly-checkout__stablecoin-note">
				{C.paybillExactAmountNote}
			</p>
			<button
				type="button"
				className="senly-checkout__stablecoin-secondary"
				onClick={onSwitchToPrompt}
			>
				{C.usePhonePromptLabel}
			</button>
		</div>
	);
}

function clientPaymentMethods(
	options: readonly CheckoutPaymentOption[],
): CheckoutPaymentMethod[] {
	const methods: CheckoutPaymentMethod[] = [];
	for (const option of options) {
		const kind = option.type === "mobile_money" ? "mobile-money" : "stablecoin";
		if (methods.some((method) => method.kind === kind)) continue;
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
		methods.push(
			option.type === "mobile_money"
				? {
						id: kind,
						kind,
						label,
						currency: option.currency,
						networks: option.networks.map((network) => ({
							id: network.id,
							label: network.name,
							logo: DEFAULT_NETWORKS.find((known) => known.id === network.id)
								?.logo,
						})),
					}
				: { id: kind, kind, label, currency: option.currency },
		);
	}
	return methods;
}

function CoinIcon() {
	return (
		<svg
			viewBox="0 0 16 16"
			width="16"
			height="16"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			aria-hidden="true"
			focusable="false"
		>
			<circle cx="8" cy="8" r="6.25" />
			<path d="M9.75 6.1c-.3-.5-.95-.85-1.75-.85-1 0-1.75.55-1.75 1.3 0 1.7 3.5.9 3.5 2.75 0 .75-.75 1.4-1.75 1.4-.85 0-1.5-.4-1.8-.95M8 4.25v1M8 10.75v1" />
		</svg>
	);
}

function NetworkOption({ network }: { network: CheckoutNetwork }) {
	return (
		<span className="senly-checkout__network">
			{network.logo ? (
				<span className="senly-checkout__network-logo" aria-hidden="true">
					{network.logo}
				</span>
			) : null}
			<span className="senly-checkout__network-label">{network.label}</span>
		</span>
	);
}

export function Checkout({
	merchant,
	onBack,
	backLabel = CHECKOUT_DEFAULTS.backLabel,
	product,
	mode = "payment",
	price,
	priceNote,
	items = [],
	summary = [],
	total,
	features = [],
	discount,
	onApplyDiscount,
	onRemoveDiscount,
	discountStatus = "idle",
	discountError,
	discountLabel = CHECKOUT_DEFAULTS.discountLabel,
	discountRowLabel = CHECKOUT_DEFAULTS.discountRowLabel,
	discountPlaceholder = CHECKOUT_DEFAULTS.discountPlaceholder,
	applyLabel = CHECKOUT_DEFAULTS.applyLabel,
	discountCode,
	defaultDiscountCode = "",
	onDiscountCodeChange,
	discountOpen,
	onDiscountOpenChange,
	discountAppliedMessage = CHECKOUT_DEFAULTS.discountAppliedMessage,
	discountRemovedMessage = CHECKOUT_DEFAULTS.discountRemovedMessage,
	notice,
	status = "idle",
	email,
	defaultEmail = "",
	onEmailChange,
	emailLabel = CHECKOUT_DEFAULTS.emailLabel,
	emailPlaceholder = CHECKOUT_DEFAULTS.emailPlaceholder,
	firstName,
	defaultFirstName = "",
	onFirstNameChange,
	firstNameLabel = CHECKOUT_DEFAULTS.firstNameLabel,
	lastName,
	defaultLastName = "",
	onLastNameChange,
	lastNameLabel = CHECKOUT_DEFAULTS.lastNameLabel,
	phoneNumber,
	defaultPhoneNumber = "",
	onPhoneNumberChange,
	phoneLabel = CHECKOUT_DEFAULTS.phoneLabel,
	phonePlaceholder = CHECKOUT_DEFAULTS.phonePlaceholder,
	paymentMethods,
	savedMethods,
	paymentMethod,
	defaultPaymentMethod = "",
	onPaymentMethodChange,
	network,
	defaultNetwork = "",
	onNetworkChange,
	networkLabel = CHECKOUT_DEFAULTS.networkLabel,
	allowBusiness = false,
	businessLabel = CHECKOUT_DEFAULTS.businessLabel,
	payLabel,
	onPay,
	processingLabel,
	promptExpiresAt,
	pendingLabel = CHECKOUT_DEFAULTS.pendingLabel,
	paidLabel = CHECKOUT_DEFAULTS.paidLabel,
	error,
	retryLabel,
	onRetry,
	successTitle,
	successDescription,
	amountPaidLabel = CHECKOUT_DEFAULTS.amountPaidLabel,
	paymentMethodLabel,
	reference,
	continueLabel = CHECKOUT_DEFAULTS.continueLabel,
	onContinue,
	emailRequiredMessage = CHECKOUT_DEFAULTS.emailRequiredMessage,
	emailInvalidMessage = CHECKOUT_DEFAULTS.emailInvalidMessage,
	firstNameRequiredMessage = CHECKOUT_DEFAULTS.firstNameRequiredMessage,
	lastNameRequiredMessage = CHECKOUT_DEFAULTS.lastNameRequiredMessage,
	requiredMessage = CHECKOUT_DEFAULTS.requiredMessage,
	invalidMessage = CHECKOUT_DEFAULTS.invalidMessage,
	kenyanPhoneMessage = CHECKOUT_DEFAULTS.kenyanPhoneMessage,
	terms,
	footer,
	contactHeading = CHECKOUT_DEFAULTS.contactHeading,
	paymentHeading = CHECKOUT_DEFAULTS.paymentHeading,
	format,
	locales,
	nonce,
	className,
	client,
	lineItemImages,
	wallets = NO_WALLETS,
	onCurrencyChange,
	currencySwitchErrorMessage = CHECKOUT_DEFAULTS.currencySwitchFailedMessage,
}: CheckoutProps) {
	const clientSnapshot = useSyncExternalStore(
		client?.subscribe ?? subscribeNothing,
		client?.getSnapshot ?? noSnapshot,
		client?.getSnapshot ?? noSnapshot,
	);
	const optionsStatus = clientSnapshot?.options.status;
	const clientTotals = clientSnapshot?.totals;
	const orderView = useMemo(
		() =>
			checkoutOrderView<ReactNode>(
				client !== undefined,
				optionsStatus,
				clientTotals,
				lineItemImages,
			),
		[client, optionsStatus, clientTotals, lineItemImages],
	);
	const serverDisplay =
		orderView.status === "server" ? orderView.display : null;
	const fromProps = orderView.status === "props";
	const displayFormat = serverDisplay?.format ?? format;
	const displayPrice = fromProps ? price : serverDisplay?.price;
	const displayTotal = fromProps ? total : serverDisplay?.total;
	const displayItems: CheckoutLineItem[] = fromProps
		? items
		: (serverDisplay?.items ?? []);
	const displaySummary: CheckoutSummaryRow[] = fromProps
		? summary
		: (serverDisplay?.summary ?? []);
	const orderTitle =
		product?.name ?? serverDisplay?.title ?? CHECKOUT_DEFAULTS.orderTitle;
	const money = (value: ReactNode | number) =>
		typeof value === "number" ? (
			<AnimatedNumber
				value={value}
				format={displayFormat}
				locales={locales}
				nonce={nonce}
			/>
		) : (
			value
		);
	const id = useId();
	const titleId = `${id}-title`;
	const statusId = `${id}-status`;
	const discountId = `${id}-discount`;
	const discountPanelId = `${id}-discount-panel`;
	const discountErrorId = `${id}-discount-error`;
	const discountInputRef = useRef<HTMLInputElement>(null);
	const discountToggleRef = useRef<HTMLButtonElement>(null);
	const discountRemoveRef = useRef<HTMLButtonElement>(null);
	const discountFormRef = useRef<HTMLDivElement>(null);
	const discountBlockRef = useRef<HTMLDivElement>(null);

	const [emailValue, setEmailValue] = useControllable(
		email,
		defaultEmail,
		onEmailChange,
	);
	const [firstNameValue, setFirstNameValue] = useControllable(
		firstName,
		defaultFirstName,
		onFirstNameChange,
	);
	const [lastNameValue, setLastNameValue] = useControllable(
		lastName,
		defaultLastName,
		onLastNameChange,
	);
	const [phone, setPhone] = useControllable(
		phoneNumber,
		defaultPhoneNumber,
		onPhoneNumberChange,
	);
	const clientOptions = clientSnapshot?.options;
	const clientMethods = useMemo(
		() =>
			clientOptions?.status === "ready"
				? clientPaymentMethods(clientOptions.value)
				: null,
		[clientOptions],
	);
	const savedRows = useMemo(
		() => savedCheckoutPaymentMethods(savedMethods),
		[savedMethods],
	);
	const optionsLoading =
		client !== undefined && clientOptions?.status === "loading";
	const optionsUnavailable =
		client !== undefined &&
		!optionsLoading &&
		!clientMethods?.length &&
		savedRows.length === 0;
	const baseMethods =
		client !== undefined
			? (clientMethods ?? [])
			: paymentMethods?.length
				? paymentMethods
				: DEFAULT_PAYMENT_METHODS;
	const methods =
		savedRows.length > 0 ? [...savedRows, ...baseMethods] : baseMethods;
	const [methodId, setMethodId] = useControllable(
		paymentMethod,
		defaultPaymentMethod,
		onPaymentMethodChange,
	);
	const sessionCurrency = clientSnapshot?.currency ?? null;
	const currencyMethods = sessionCurrency
		? methods.filter(
				(method) => !method.currency || method.currency === sessionCurrency,
			)
		: methods;
	const selectedMethod =
		selectCheckoutOption(
			currencyMethods.length ? currencyMethods : methods,
			methodId,
		) ?? DEFAULT_PAYMENT_METHODS[0]!;
	const [switchingTo, setSwitchingTo] = useState<string | null>(null);
	const [switchFailed, setSwitchFailed] = useState(false);
	const [stablecoinLocked, setStablecoinLocked] = useState(false);
	const stablecoinSelected =
		selectedMethod.kind === "stablecoin" && switchingTo === null;
	const assetLogos = useMemo(() => {
		const option = clientOptions?.value.find(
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
	}, [clientOptions]);
	const networks = selectedMethod.networks ?? [];
	const [networkId, setNetworkId] = useControllable(
		network,
		defaultNetwork,
		onNetworkChange,
	);
	const selectedNetwork = selectCheckoutOption(networks, networkId);
	const [channel, setChannel] = useState<CheckoutMobileMoneyChannel>("prompt");
	const paybillAvailable =
		selectedMethod.kind === "mobile-money" &&
		clientOptions?.status === "ready" &&
		clientOptions.value.some(
			(option) =>
				option.type === "mobile_money" &&
				option.networks.some(
					(entry) => entry.id === selectedNetwork?.id && entry.payWithReference,
				),
		);
	const paybillChannel = paybillAvailable && channel === "paybill";
	const [paybillExpired, setPaybillExpired] = useState(false);
	const [promptEnded, setPromptEnded] = useState(false);
	const [business, setBusiness] = useState(false);
	const [paidWith, setPaidWith] = useState<ReactNode>(null);
	const [stablecoinReceipt, setStablecoinReceipt] =
		useState<StablecoinReceipt | null>(null);
	const [errors, setErrors] = useState<CheckoutFieldErrors>(
		NO_CHECKOUT_FIELD_ERRORS,
	);
	const [innerDiscountOpen, setInnerDiscountOpen] = useState(false);
	const discountOpenValue = discountOpen ?? innerDiscountOpen;
	const setDiscountOpen = (next: boolean) => {
		if (discountOpen === undefined) setInnerDiscountOpen(next);
		onDiscountOpenChange?.(next);
	};
	const [discountCodeValue, setDiscountCode] = useControllable(
		discountCode,
		defaultDiscountCode,
		onDiscountCodeChange,
	);
	const [shownDiscount, setShownDiscount] = useState(discount);
	const [shownError, setShownError] = useState(discountError);
	const clientPay = useRef<{
		key: string;
		input: Omit<CheckoutPayInput, "idempotencyKey">;
	} | null>(null);
	const clientPayController = useRef<AbortController | null>(null);
	const clientUnmounted = useRef(false);
	const handledMobileAttemptId = useRef<string | null>(null);
	const stopClientPoll = useRef<(() => void) | null>(null);
	const [clientReference, setClientReference] = useState<string | null>(null);
	useEffect(() => {
		clientUnmounted.current = false;
		return () => {
			clientUnmounted.current = true;
			clientPayController.current?.abort();
			clientPayController.current = null;
			stopClientPoll.current?.();
			stopClientPoll.current = null;
		};
	}, []);
	useEffect(() => {
		clientPay.current = null;
	}, [phone, channel, selectedNetwork?.id, selectedMethod.id, sessionCurrency]);
	const submitClientPay = (attempt: {
		key: string;
		input: Omit<CheckoutPayInput, "idempotencyKey">;
	}) => {
		if (!client) return;
		clientPayController.current?.abort();
		const controller = new AbortController();
		clientPayController.current = controller;
		sendFlow({ type: "HOST_PROCESSING" });
		handledMobileAttemptId.current = null;
		setPaybillExpired(false);
		setPromptEnded(false);
		client.transport
			.pay({ ...attempt.input, idempotencyKey: attempt.key }, controller.signal)
			.then(
				(result) => {
					if (controller.signal.aborted || clientUnmounted.current) return;
					if (result.nextAction.type === "complete") {
						clientPay.current = null;
						stopClientPoll.current?.();
						stopClientPoll.current = null;
						sendFlow({ type: "HOST_SUCCEEDED" });
						return;
					}
					stopClientPoll.current?.();
					stopClientPoll.current = client.pollAttempt();
				},
				() => {
					if (controller.signal.aborted || clientUnmounted.current) return;
					sendFlow({ type: "HOST_FAILED" });
				},
			);
	};
	const switchToPhonePrompt = () => {
		clientPayController.current?.abort();
		clientPayController.current = null;
		stopClientPoll.current?.();
		stopClientPoll.current = null;
		clientPay.current = null;
		setChannel("prompt");
		sendFlow({ type: "HOST_IDLE" });
	};
	const [flowSnapshot, sendFlow] = useMachineActor(
		checkoutFlowMachine,
		(previous) => ({
			status: client ? "idle" : status,
			request: previous?.context.request,
		}),
		(event) => {
			if (event.type === "retry") {
				if (client) {
					if (clientPay.current) {
						submitClientPay(clientPay.current);
					} else {
						submitCurrentForm();
					}
					return;
				}
				onRetry?.();
				return;
			}
			setPaidWith(selectedNetwork?.label ?? selectedMethod.label);
			if (client && selectedMethod.kind === "saved") {
				const nextInput: Omit<CheckoutPayInput, "idempotencyKey"> = {
					selection: { id: selectedMethod.id },
					customer: {
						email: event.request.email,
						firstName: event.request.firstName,
						lastName: event.request.lastName,
					},
				};
				const prev = clientPay.current;
				const sameRequest =
					prev !== null &&
					"id" in prev.input.selection &&
					prev.input.selection.id === selectedMethod.id &&
					prev.input.customer?.email === event.request.email &&
					prev.input.customer?.firstName === event.request.firstName &&
					prev.input.customer?.lastName === event.request.lastName;
				clientPay.current = {
					key: sameRequest ? prev.key : newIdempotencyKey(),
					input: nextInput,
				};
				submitClientPay(clientPay.current);
				return;
			}
			if (client && event.request.network) {
				const selection: CheckoutPayInput["selection"] = paybillChannel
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
				const prev = clientPay.current;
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
				clientPay.current = {
					key: sameRequest ? prev.key : newIdempotencyKey(),
					input: nextInput,
				};
				submitClientPay(clientPay.current);
				return;
			}
			onPay?.(event.request);
		},
	);
	useLayoutEffect(() => {
		if (!client) sendFlow(PAYMENT_FLOW_STATUS_EVENT[status]);
	}, [client, status, sendFlow]);
	const mobileAttempt =
		clientSnapshot?.attempt?.type === "mobile_money"
			? clientSnapshot.attempt
			: null;
	useEffect(() => {
		if (!mobileAttempt || !clientPay.current) return;
		if (mobileAttempt.stage === "awaiting_approval") return;
		if (handledMobileAttemptId.current === mobileAttempt.id) return;
		handledMobileAttemptId.current = mobileAttempt.id;
		clientPay.current = null;
		stopClientPoll.current?.();
		stopClientPoll.current = null;
		if (mobileAttempt.stage === "succeeded") {
			setClientReference(mobileAttempt.reference);
			sendFlow({ type: "HOST_SUCCEEDED" });
		} else {
			setPaybillExpired(
				mobileAttempt.stage === "expired" &&
					mobileAttempt.payWithReference !== null,
			);
			setPromptEnded(mobileAttempt.payWithReference === null);
			sendFlow({ type: "HOST_FAILED" });
		}
	}, [mobileAttempt, sendFlow]);
	const flow = paymentFlowView(flowSnapshot);
	const failed = flow.status === "failed";
	const showFailure = flow.failureShown;
	const networkName =
		selectedNetwork?.label ?? CHECKOUT_DEFAULTS.mobileMoneyLabel;
	const failureText =
		error ??
		(paybillExpired
			? CHECKOUT_DEFAULTS.paybillExpiredMessage
			: promptEnded
				? fill(CHECKOUT_DEFAULTS.promptNotConfirmedMessage, {
						network: networkName,
					})
				: CHECKOUT_DEFAULTS.failureMessage);
	const retryText =
		retryLabel ??
		(promptEnded && !paybillExpired
			? CHECKOUT_DEFAULTS.resendPromptLabel
			: CHECKOUT_DEFAULTS.retryLabel);
	const [shownFailure, setShownFailure] = useState<ReactNode>(failureText);
	useEffect(() => {
		if (failed) setShownFailure(failureText);
	}, [failed, failureText]);
	const [announcement, setAnnouncement] = useState("");
	const [typing, setTyping] = useState(false);
	const hadDiscount = useRef(Boolean(discount));
	const focusInDiscount = useRef(false);
	const appliedCode = discount?.code;
	const visibleDiscount = discount ?? shownDiscount;

	useEffect(() => {
		if (discount) setShownDiscount(discount);
	}, [discount]);

	useLayoutEffect(() => {
		const applied = appliedCode !== undefined;
		if (applied === hadDiscount.current) return;
		hadDiscount.current = applied;
		setAnnouncement(applied ? discountAppliedMessage : discountRemovedMessage);
		const active = document.activeElement;
		const focusWasInside =
			focusInDiscount.current &&
			(active === null ||
				active === document.body ||
				discountBlockRef.current?.contains(active) === true);
		if (applied) {
			setDiscountOpen(false);
			setDiscountCode("");
		}
		if (focusWasInside)
			(applied ? discountRemoveRef : discountToggleRef).current?.focus();
	}, [appliedCode]);

	useEffect(() => {
		if (!discountError) return;
		setShownError(discountError);
		const form = discountFormRef.current;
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
	}, [discountError]);

	useEffect(() => {
		if (
			!discountCodeValue ||
			document.activeElement === discountInputRef.current
		) {
			setTyping(false);
			return;
		}
		setTyping(true);
		const timer = window.setTimeout(() => setTyping(false), 1200);
		return () => clearTimeout(timer);
	}, [discountCodeValue]);

	useEffect(() => {
		const onPointer = (event: PointerEvent) => {
			const block = discountBlockRef.current;
			if (!(event.target instanceof Node && block?.contains(event.target)))
				focusInDiscount.current = false;
		};
		document.addEventListener("pointerdown", onPointer, true);
		return () => document.removeEventListener("pointerdown", onPointer, true);
	}, []);

	const processing = flow.status === "processing";
	const succeeded = flow.status === "succeeded";
	const { phase, locked, receipt, receiptMounted } = flow;
	const formRef = useRef<HTMLFormElement>(null);
	const focusFirstError = useRef(false);
	useLayoutEffect(() => {
		if (!focusFirstError.current) return;
		focusFirstError.current = false;
		formRef.current
			?.querySelector<HTMLInputElement>(
				'.senly-checkout__input[aria-invalid="true"]',
			)
			?.focus();
	}, [errors]);
	const successTitleRef = useRef<HTMLHeadingElement>(null);
	useLayoutEffect(() => {
		if (receipt && checkoutFocusLost(formRef.current))
			successTitleRef.current?.focus();
	}, [receipt]);

	const applying = discountStatus === "applying";
	const revealOpen = discountOpenValue && !discount;
	const showAddDiscount = !revealOpen && !discount;
	const subscription = mode === "subscription";
	const payText =
		payLabel ??
		(subscription
			? CHECKOUT_DEFAULTS.subscribeLabel
			: CHECKOUT_DEFAULTS.payLabel);
	const paybillView =
		processing && paybillChannel && mobileAttempt?.stage === "awaiting_approval"
			? mobileAttempt.payWithReference
			: null;
	const approveText =
		processingLabel ??
		(paybillChannel
			? CHECKOUT_DEFAULTS.paybillWaitingLabel
			: checkoutApproveText(phone));
	const promptPending =
		processing && selectedMethod.kind === "mobile-money" && !paybillChannel;
	const promptWindow = !promptPending
		? null
		: client
			? mobileAttempt?.stage === "awaiting_approval" &&
				mobileAttempt.expiresAt !== null
				? {
						expiresAt: mobileAttempt.expiresAt,
						serverTime: mobileAttempt.serverTime,
					}
				: null
			: promptExpiresAt
				? { expiresAt: promptExpiresAt, serverTime: null }
				: null;
	const promptWait = usePromptWait(
		promptWindow?.expiresAt ?? null,
		promptWindow?.serverTime ?? null,
	);
	const promptHint = promptPending
		? fill(CHECKOUT_DEFAULTS.promptPinHint, { network: networkName })
		: null;
	const promptTimeText =
		promptWait?.kind === "counting"
			? fill(CHECKOUT_DEFAULTS.promptTimeLeftLabel, { time: promptWait.time })
			: promptWait?.kind === "confirming"
				? fill(CHECKOUT_DEFAULTS.promptConfirmingLabel, {
						network: networkName,
					})
				: null;
	const termsText = terms ?? checkoutTermsText(mode, merchant?.name);
	const successText =
		successTitle ??
		(subscription
			? CHECKOUT_DEFAULTS.subscriptionSuccessTitle
			: CHECKOUT_DEFAULTS.paymentSuccessTitle);

	function submitCurrentForm() {
		if (locked || stablecoinSelected || switchingTo !== null) return;
		const values = {
			email: emailValue,
			firstName: firstNameValue,
			lastName: lastNameValue,
			phoneNumber: phone,
		};
		const next = validateCheckoutFields(
			values,
			{
				emailRequiredMessage,
				emailInvalidMessage,
				firstNameRequiredMessage,
				lastNameRequiredMessage,
				requiredMessage,
				invalidMessage,
				kenyanPhoneMessage,
			},
			selectedMethod.kind,
			selectedNetwork?.id ?? null,
			paybillChannel ? "paybill" : "prompt",
		);
		const invalid = hasCheckoutFieldErrors(next);
		setErrors(next);
		if (invalid) {
			sendFlow({ type: "SUBMIT_INVALID" });
			focusFirstError.current = true;
			return;
		}
		sendFlow({
			type: "PAY",
			request: checkoutPayment(values, {
				business,
				paymentMethod: selectedMethod.id,
				network: selectedNetwork?.id ?? null,
			}),
		});
	}

	function handleSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		submitCurrentForm();
	}

	function validateContact(): CheckoutPayInput["customer"] | null {
		const next = validateCheckoutFields(
			{
				email: emailValue,
				firstName: firstNameValue,
				lastName: lastNameValue,
				phoneNumber: phone,
			},
			{
				emailRequiredMessage,
				emailInvalidMessage,
				firstNameRequiredMessage,
				lastNameRequiredMessage,
				requiredMessage,
				invalidMessage,
				kenyanPhoneMessage,
			},
			"stablecoin",
			null,
		);
		setErrors(next);
		if (!hasCheckoutFieldErrors(next))
			return {
				email: emailValue,
				firstName: firstNameValue,
				lastName: lastNameValue,
			};
		focusFirstError.current = true;
		return null;
	}

	function chooseMethod(method: CheckoutPaymentMethod) {
		setSwitchFailed(false);
		const currency = method.currency;
		if (!client || !currency || currency === sessionCurrency) {
			setMethodId(method.id);
			return;
		}
		setSwitchingTo(method.id);
		client.switchCurrency(currency).then(
			() => {
				setSwitchingTo(null);
				setMethodId(method.id);
				onCurrencyChange?.(currency);
			},
			(error) => {
				setSwitchingTo(null);
				if (!isAbortError(error)) setSwitchFailed(true);
			},
		);
	}

	function applyDiscount() {
		const code = discountCodeValue.trim();
		if (!code || applying) return;
		onApplyDiscount?.(code);
	}

	function removeDiscount() {
		onRemoveDiscount?.();
	}

	function openDiscount() {
		setDiscountOpen(true);
		requestAnimationFrame(() => discountInputRef.current?.focus());
	}

	function closeDiscount() {
		setDiscountOpen(false);
		requestAnimationFrame(() => discountToggleRef.current?.focus());
	}

	function field(
		key: keyof CheckoutFieldErrors,
		label: ReactNode,
		input: {
			value: string;
			onChange: (next: string) => void;
			type?: string;
			inputMode?: "email" | "tel" | "text";
			autoComplete: string;
			placeholder?: string;
		},
	) {
		const inputId = `${id}-${key}`;
		const errorId = `${inputId}-error`;
		const message = errors[key];
		return (
			<div className="senly-checkout__field">
				<label htmlFor={inputId} className="senly-checkout__label">
					{label}
				</label>
				<input
					id={inputId}
					type={input.type ?? "text"}
					inputMode={input.inputMode}
					autoComplete={input.autoComplete}
					placeholder={input.placeholder}
					spellCheck={input.type === "email" ? false : undefined}
					className="senly-checkout__input"
					value={input.value}
					disabled={locked || stablecoinLocked}
					aria-invalid={message ? true : undefined}
					aria-describedby={message ? errorId : undefined}
					onChange={(event) => {
						input.onChange(event.target.value);
						if (message) setErrors((prev) => ({ ...prev, [key]: null }));
					}}
				/>
				{message ? (
					<p id={errorId} className="senly-checkout__field-error">
						{message}
					</p>
				) : null}
			</div>
		);
	}

	const hasDiscount = Boolean(onApplyDiscount || discount);
	const discountBlock = hasDiscount ? (
		<div
			ref={discountBlockRef}
			className="senly-checkout__discount"
			data-locked={locked ? "" : undefined}
			onFocus={() => {
				focusInDiscount.current = true;
			}}
			onBlur={(event) => {
				const next = event.relatedTarget;
				if (next instanceof Node && !event.currentTarget.contains(next))
					focusInDiscount.current = false;
			}}
		>
			<p className="senly-checkout__sr-only" role="status" aria-live="polite">
				{announcement}
			</p>
			{onApplyDiscount ? (
				<div
					className="senly-checkout__collapse"
					data-open={showAddDiscount ? "" : undefined}
					inert={!showAddDiscount || locked}
				>
					<div className="senly-checkout__collapse-inner">
						<div className="senly-checkout__discount-row">
							<button
								ref={discountToggleRef}
								type="button"
								className="senly-checkout__pill senly-checkout__discount-toggle"
								aria-expanded={revealOpen}
								aria-controls={discountPanelId}
								onClick={openDiscount}
							>
								<TagIcon />
								{discountLabel}
							</button>
						</div>
					</div>
				</div>
			) : null}
			{onApplyDiscount ? (
				<div
					id={discountPanelId}
					className="senly-checkout__collapse"
					data-open={revealOpen ? "" : undefined}
					inert={!revealOpen || locked}
					onBlur={(event) => {
						const next = event.relatedTarget;
						if (
							!discountCodeValue.trim() &&
							!(next instanceof Node && event.currentTarget.contains(next))
						)
							setDiscountOpen(false);
					}}
				>
					<div className="senly-checkout__collapse-inner">
						<div
							ref={discountFormRef}
							className="senly-checkout__discount-form"
						>
							<div className="senly-checkout__discount-field">
								<label htmlFor={discountId} className="senly-checkout__sr-only">
									{discountPlaceholder}
								</label>
								<input
									ref={discountInputRef}
									id={discountId}
									className="senly-checkout__input senly-checkout__input--discount"
									placeholder={discountPlaceholder}
									value={discountCodeValue}
									readOnly={applying}
									autoComplete="off"
									spellCheck={false}
									aria-invalid={discountError ? true : undefined}
									aria-describedby={discountError ? discountErrorId : undefined}
									onChange={(event) => setDiscountCode(event.target.value)}
									onKeyDown={(event) => {
										if (event.key === "Enter") {
											event.preventDefault();
											applyDiscount();
										}
										if (event.key === "Escape") closeDiscount();
									}}
								/>
								<span
									className="senly-checkout__ghost"
									data-on={typing && !applying ? "" : undefined}
									aria-hidden="true"
								>
									<span className="senly-checkout__ghost-text">
										{discountCodeValue}
									</span>
									<span className="senly-checkout__caret" />
								</span>
							</div>
							<button
								type="button"
								className="senly-checkout__apply"
								data-busy={applying ? "" : undefined}
								aria-busy={applying || undefined}
								disabled={!discountCodeValue.trim() && !applying}
								onClick={applyDiscount}
							>
								<span className="senly-checkout__swap senly-checkout__swap--label">
									{applyLabel}
								</span>
								<span
									className="senly-checkout__swap senly-checkout__swap--busy"
									aria-hidden="true"
								>
									<span className="senly-checkout__spinner" />
								</span>
							</button>
						</div>
						<p className="senly-checkout__sr-only" role="alert">
							{discountError}
						</p>
						<div
							className="senly-checkout__collapse"
							data-open={discountError ? "" : undefined}
						>
							<div className="senly-checkout__collapse-inner">
								<p
									id={discountErrorId}
									className="senly-checkout__discount-error"
									aria-hidden="true"
								>
									{discountError ?? shownError}
								</p>
							</div>
						</div>
					</div>
				</div>
			) : null}
			{onApplyDiscount || visibleDiscount ? (
				<div
					className="senly-checkout__collapse"
					data-open={discount ? "" : undefined}
					inert={!discount}
					aria-hidden={discount ? undefined : true}
				>
					<div className="senly-checkout__collapse-inner">
						<div className="senly-checkout__discount-row">
							<div className="senly-checkout__discount-code" inert={locked}>
								<span className="senly-checkout__pill senly-checkout__chip">
									<TagIcon />
									<span className="senly-checkout__sr-only">
										{discountRowLabel}{" "}
									</span>
									<span
										className="senly-checkout__chip-code"
										translate="no"
										title={visibleDiscount?.code}
									>
										{visibleDiscount?.code}
									</span>
									{onRemoveDiscount ? (
										<button
											ref={discountRemoveRef}
											type="button"
											className="senly-checkout__chip-remove"
											aria-label={fill(CHECKOUT_DEFAULTS.removeDiscountLabel, {
												code: visibleDiscount?.code ?? "",
											})}
											onClick={removeDiscount}
										>
											<CloseIcon />
										</button>
									) : null}
								</span>
								{visibleDiscount?.label ? (
									<span className="senly-checkout__discount-label">
										{visibleDiscount.label}
									</span>
								) : null}
							</div>
							<span className="senly-checkout__discount-amount">
								{visibleDiscount && fromProps
									? money(visibleDiscount.amount)
									: null}
							</span>
						</div>
					</div>
				</div>
			) : null}
		</div>
	) : null;

	const discountAt = checkoutDiscountRowIndex(displaySummary);
	const rows = displaySummary.map((row, index) => (
		<div
			key={index}
			className="senly-checkout__row"
			data-emphasis={row.emphasis ? "" : undefined}
		>
			<dt>{row.label}</dt>
			<dd>{money(row.value)}</dd>
		</div>
	));
	const rowsBefore = rows.slice(0, discountAt);
	const rowsAfter = rows.slice(discountAt);

	const networkLabelId = `${id}-network-label`;
	const networkTriggerId = `${id}-network`;
	const networkField = selectedNetwork ? (
		<div className="senly-checkout__field">
			<label
				id={networkLabelId}
				htmlFor={networkTriggerId}
				className="senly-checkout__label"
			>
				{networkLabel}
			</label>
			<Select
				value={selectedNetwork.id}
				onValueChange={(next) => {
					if (next) setNetworkId(next);
				}}
				disabled={locked}
				nonce={nonce}
			>
				<SelectTrigger
					id={networkTriggerId}
					aria-labelledby={networkLabelId}
					className="senly-checkout__select"
				>
					<SelectValue className="senly-checkout__select-value">
						{(value: string) => {
							const option = networks.find((item) => item.id === value);
							return option ? <NetworkOption network={option} /> : null;
						}}
					</SelectValue>
				</SelectTrigger>
				<SelectContent>
					{networks.map((option) => (
						<SelectItem
							key={option.id}
							value={option.id}
							className="senly-checkout__select-item"
						>
							<NetworkOption network={option} />
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</div>
	) : null;

	return (
		<section
			className={cn("senly-checkout", className)}
			data-status={flow.status}
			aria-labelledby={titleId}
		>
			<div className="senly-checkout__layout">
				<div className="senly-checkout__order">
					{onBack || merchant ? (
						<header className="senly-checkout__merchant">
							{onBack ? (
								<button
									type="button"
									className="senly-checkout__back"
									aria-label={backLabel}
									onClick={onBack}
								>
									<BackIcon />
								</button>
							) : null}
							{merchant?.logo ? (
								<span className="senly-checkout__logo">{merchant.logo}</span>
							) : null}
							{merchant ? (
								<span
									className="senly-checkout__merchant-name"
									title={merchant.name}
								>
									{merchant.name}
								</span>
							) : null}
						</header>
					) : null}

					<div
						className="senly-checkout__summary"
						data-thumbs={
							displayItems.some((item) => item.image) ? "" : undefined
						}
					>
						<div
							className="senly-checkout__headline"
							aria-busy={orderView.status === "loading" ? true : undefined}
						>
							<h2 id={titleId} className="senly-checkout__title">
								{orderView.status === "loading" && !product ? (
									<>
										<span className="senly-checkout__sr-only">
											{CHECKOUT_DEFAULTS.orderTitle}
										</span>
										<span
											className="senly-checkout__skeleton senly-checkout__skeleton--title"
											aria-hidden="true"
										/>
									</>
								) : subscription ? (
									<>Subscribe to {orderTitle}</>
								) : (
									orderTitle
								)}
							</h2>
							{orderView.status === "loading" ? (
								<>
									<p className="senly-checkout__sr-only" role="status">
										{CHECKOUT_DEFAULTS.totalsLoadingMessage}
									</p>
									<span
										className="senly-checkout__skeleton senly-checkout__skeleton--price"
										aria-hidden="true"
									/>
								</>
							) : orderView.status === "failed" ? (
								<p className="senly-checkout__description" role="status">
									{CHECKOUT_DEFAULTS.totalsUnavailableMessage}
								</p>
							) : (
								<p className="senly-checkout__price">
									<span className="senly-checkout__price-value">
										{money(displayPrice)}
									</span>
									{priceNote ? (
										<span className="senly-checkout__price-note">
											{priceNote}
										</span>
									) : null}
								</p>
							)}
							{product?.description ? (
								<p className="senly-checkout__description">
									{product.description}
								</p>
							) : null}
						</div>

						{displayItems.length > 0 ? (
							<ul className="senly-checkout__items">
								{displayItems.map((item, index) => (
									<li key={index} className="senly-checkout__item">
										{item.image ? (
											<span className="senly-checkout__thumb">
												{item.image}
											</span>
										) : null}
										<div className="senly-checkout__item-body">
											<span className="senly-checkout__item-name">
												{item.name}
											</span>
											{item.description || item.quantity ? (
												<span className="senly-checkout__item-meta">
													{item.description}
													{item.description && item.quantity ? " · " : null}
													{item.quantity
														? fill(CHECKOUT_DEFAULTS.quantityLabel, {
																quantity: item.quantity,
															})
														: null}
												</span>
											) : null}
										</div>
										<span className="senly-checkout__item-amount">
											{money(item.amount)}
										</span>
									</li>
								))}
							</ul>
						) : null}

						{orderView.status === "loading" ? (
							<div className="senly-checkout__totals" aria-hidden="true">
								<div className="senly-checkout__rows">
									{[0, 1].map((row) => (
										<div
											key={row}
											className="senly-checkout__row"
											data-skeleton=""
											data-emphasis={row === 1 ? "" : undefined}
										>
											<span className="senly-checkout__skeleton senly-checkout__skeleton--row-label" />
											<span className="senly-checkout__skeleton senly-checkout__skeleton--amount" />
										</div>
									))}
								</div>
							</div>
						) : displaySummary.length > 0 || discountBlock ? (
							<div className="senly-checkout__totals">
								{rowsBefore.length > 0 ? (
									<dl className="senly-checkout__rows">{rowsBefore}</dl>
								) : null}
								{discountBlock}
								{rowsAfter.length > 0 ? (
									<dl className="senly-checkout__rows">{rowsAfter}</dl>
								) : null}
							</div>
						) : null}

						{features.length > 0 ? (
							<ul className="senly-checkout__features">
								{features.map((feature, index) => (
									<li key={index}>
										<CheckIcon />
										<span>{feature}</span>
									</li>
								))}
							</ul>
						) : null}
					</div>
				</div>

				<div className="senly-checkout__main">
					<div className="senly-checkout__pane">
						<form
							ref={formRef}
							className="senly-checkout__form"
							noValidate
							onSubmit={handleSubmit}
							data-hidden={receipt ? "" : undefined}
							inert={receipt}
							aria-hidden={receipt ? true : undefined}
						>
							{notice ? (
								<div className="senly-checkout__notice">
									<InfoIcon />
									<div className="senly-checkout__notice-body">
										<p className="senly-checkout__notice-title">
											{notice.title}
										</p>
										{notice.description ? (
											<p className="senly-checkout__notice-text">
												{notice.description}
											</p>
										) : null}
										{notice.action && isSafeHref(notice.action.href) ? (
											<a
												className="senly-checkout__link"
												href={notice.action.href}
											>
												{notice.action.label}
											</a>
										) : notice.action ? (
											<span className="senly-checkout__notice-text">
												{notice.action.label}
											</span>
										) : null}
									</div>
								</div>
							) : null}

							<fieldset className="senly-checkout__section">
								<legend className="senly-checkout__heading">
									{contactHeading}
								</legend>
								{field("email", emailLabel, {
									value: emailValue,
									onChange: setEmailValue,
									type: "email",
									inputMode: "email",
									autoComplete: "email",
									placeholder: emailPlaceholder,
								})}
								{field("firstName", firstNameLabel, {
									value: firstNameValue,
									onChange: setFirstNameValue,
									autoComplete: "given-name",
								})}
								{field("lastName", lastNameLabel, {
									value: lastNameValue,
									onChange: setLastNameValue,
									autoComplete: "family-name",
								})}
							</fieldset>

							<fieldset className="senly-checkout__section">
								<legend className="senly-checkout__heading">
									{paymentHeading}
								</legend>
								{optionsLoading ? (
									<div className="senly-checkout__methods" aria-busy="true">
										<p className="senly-checkout__sr-only" role="status">
											{CHECKOUT_DEFAULTS.paymentMethodsLoadingMessage}
										</p>
										{[0, 1].map((row) => (
											<div
												key={row}
												className="senly-checkout__method"
												data-skeleton=""
												aria-hidden="true"
											>
												<span className="senly-checkout__method-header">
													<span className="senly-checkout__skeleton senly-checkout__skeleton--radio" />
													<span className="senly-checkout__skeleton senly-checkout__skeleton--label" />
												</span>
											</div>
										))}
									</div>
								) : optionsUnavailable ? (
									<div className="senly-checkout__notice" role="status">
										<InfoIcon />
										<div className="senly-checkout__notice-body">
											<p className="senly-checkout__notice-title">
												{CHECKOUT_DEFAULTS.paymentUnavailableMessage}
											</p>
										</div>
									</div>
								) : (
									<div className="senly-checkout__methods">
										{methods.map((method) => {
											const selected =
												method.id === (switchingTo ?? selectedMethod.id);
											const open =
												selected &&
												switchingTo === null &&
												method.id === selectedMethod.id;
											const icon =
												method.icon ??
												(method.kind === "mobile-money" ||
												method.kind === "saved" ? (
													<PhoneIcon />
												) : method.kind === "stablecoin" ? (
													<CoinIcon />
												) : null);
											const logos =
												method.kind === "stablecoin"
													? assetLogos.map(({ symbol, logo }) => ({
															id: symbol,
															logo: <LogoMark logo={logo} size={18} />,
														}))
													: selected && selectedNetwork?.logo
														? [selectedNetwork]
														: (method.networks?.filter(
																(option) => option.logo,
															) ?? []);
											return (
												<div
													key={method.id}
													className="senly-checkout__method"
													data-selected={selected ? "" : undefined}
													aria-busy={switchingTo === method.id || undefined}
												>
													<label className="senly-checkout__method-header">
														<input
															type="radio"
															className="senly-checkout__method-radio"
															name={`${id}-method`}
															value={method.id}
															checked={selected}
															disabled={
																locked ||
																stablecoinLocked ||
																switchingTo !== null
															}
															onChange={() => chooseMethod(method)}
														/>
														{icon ? (
															<span className="senly-checkout__method-icon">
																{icon}
															</span>
														) : null}
														<span className="senly-checkout__method-label">
															{method.label}
														</span>
														{method.detail ? (
															<span className="senly-checkout__method-detail">
																{method.detail}
															</span>
														) : null}
														{switchingTo === method.id ? (
															<span
																className="senly-checkout__spinner"
																aria-hidden="true"
															/>
														) : logos.length > 0 ? (
															<span
																className="senly-checkout__method-logos"
																aria-hidden="true"
															>
																{logos.map((option) => (
																	<span
																		key={option.id}
																		className="senly-checkout__method-logo"
																	>
																		{option.logo}
																	</span>
																))}
															</span>
														) : null}
													</label>
													{method.kind === "saved" ? null : method.kind ===
													  "stablecoin" ? (
														client ? (
															<MethodCollapse open={open}>
																<div className="senly-checkout__method-body">
																	<StablecoinPayment
																		client={client}
																		wallets={wallets}
																		customer={{
																			email: emailValue,
																			firstName: firstNameValue,
																			lastName: lastNameValue,
																		}}
																		validateContact={validateContact}
																		onLockChange={setStablecoinLocked}
																		onPaid={(paid) => {
																			setStablecoinReceipt(paid);
																			sendFlow({ type: "HOST_SUCCEEDED" });
																		}}
																	/>
																</div>
															</MethodCollapse>
														) : null
													) : (
														<MethodCollapse open={open}>
															<div className="senly-checkout__method-body">
																{paybillView ? (
																	<PaybillInstructions
																		view={paybillView}
																		onSwitchToPrompt={switchToPhonePrompt}
																	/>
																) : (
																	<>
																		{networkField}
																		{paybillAvailable ? (
																			<fieldset
																				className="senly-checkout__channels"
																				disabled={locked}
																			>
																				<legend className="senly-checkout__sr-only">
																					{CHECKOUT_DEFAULTS.channelLabel}
																				</legend>
																				{(
																					[
																						[
																							"prompt",
																							CHECKOUT_DEFAULTS.promptChannelLabel,
																						],
																						[
																							"paybill",
																							CHECKOUT_DEFAULTS.paybillChannelLabel,
																						],
																					] as const
																				).map(([value, label]) => (
																					<label
																						key={value}
																						className="senly-checkout__channel"
																					>
																						<input
																							type="radio"
																							name={`${id}-channel`}
																							value={value}
																							checked={channel === value}
																							onChange={() => {
																								setChannel(value);
																								setErrors((prev) => ({
																									...prev,
																									phone: null,
																								}));
																							}}
																						/>
																						{label}
																					</label>
																				))}
																			</fieldset>
																		) : null}
																		{paybillChannel ? (
																			<p className="senly-checkout__stablecoin-note">
																				{fill(CHECKOUT_DEFAULTS.paybillNote, {
																					network: selectedNetwork?.label ?? "",
																				})}
																			</p>
																		) : (
																			field("phone", phoneLabel, {
																				value: phone,
																				onChange: setPhone,
																				type: "tel",
																				inputMode: "tel",
																				autoComplete: "tel",
																				placeholder: phonePlaceholder,
																			})
																		)}
																	</>
																)}
															</div>
														</MethodCollapse>
													)}
												</div>
											);
										})}
									</div>
								)}
								{switchFailed ? (
									<p className="senly-checkout__field-error" role="alert">
										{currencySwitchErrorMessage}
									</p>
								) : null}
								{allowBusiness ? (
									<label className="senly-checkout__check">
										<input
											type="checkbox"
											checked={business}
											disabled={locked}
											onChange={(event) => setBusiness(event.target.checked)}
										/>
										<span>{businessLabel}</span>
									</label>
								) : null}
							</fieldset>

							{stablecoinSelected ||
							optionsLoading ||
							optionsUnavailable ? null : (
								<div className="senly-checkout__submit">
									<button
										type="submit"
										className="senly-checkout__pay"
										data-phase={phase}
										aria-disabled={locked ? true : undefined}
										aria-describedby={statusId}
									>
										<span
											className="senly-checkout__pay-label"
											data-pay-label="idle"
											aria-hidden={phase !== "idle"}
										>
											{payText}
										</span>
										<span
											className="senly-checkout__pay-label"
											data-pay-label="pending"
											aria-hidden={phase !== "pending"}
										>
											{pendingLabel}
										</span>
										<span
											className="senly-checkout__sr-only"
											aria-hidden={phase !== "paid"}
										>
											{paidLabel}
										</span>
										<span
											className="senly-checkout__pay-icon"
											aria-hidden="true"
										>
											<span className="senly-checkout__pay-icon-scale">
												<PayIcon />
											</span>
										</span>
									</button>
									<p
										id={statusId}
										className="senly-checkout__sr-only"
										role="status"
										aria-live="polite"
									>
										{processing ? (
											<>
												{approveText}
												{promptHint ? ` ${promptHint}` : null}
											</>
										) : succeeded ? (
											successText
										) : null}
									</p>
									<p className="senly-checkout__sr-only" role="alert">
										{showFailure ? failureText : null}
									</p>
									<div
										className="senly-checkout__collapse"
										data-open={showFailure ? "" : undefined}
										inert={!showFailure}
									>
										<div className="senly-checkout__collapse-inner">
											<p className="senly-checkout__failed">
												<span aria-hidden="true">
													{showFailure ? failureText : shownFailure}
												</span>
												{onRetry || client ? (
													<button
														type="button"
														className="senly-checkout__retry"
														onClick={() => {
															setErrors(NO_CHECKOUT_FIELD_ERRORS);
															sendFlow({
																type: "RETRY",
																hostRetries: Boolean(onRetry || client),
															});
														}}
													>
														{retryText}
													</button>
												) : null}
											</p>
										</div>
									</div>
									<div
										className="senly-checkout__message"
										data-state={processing ? "approve" : "terms"}
									>
										<div
											className="senly-checkout__approve"
											aria-hidden="true"
											inert={!processing}
										>
											<p>{approveText}</p>
											{promptHint ? (
												<p className="senly-checkout__approve-hint">
													{promptHint}
												</p>
											) : null}
											{promptTimeText ? (
												<p className="senly-checkout__pill senly-checkout__approve-time">
													{promptTimeText}
												</p>
											) : null}
										</div>
										{termsText ? (
											<p
												className="senly-checkout__terms"
												aria-hidden={processing ? true : undefined}
												inert={processing}
											>
												{termsText}
											</p>
										) : null}
									</div>
								</div>
							)}
						</form>

						{receipt || receiptMounted ? (
							<div
								className="senly-checkout__success"
								aria-hidden={receipt ? undefined : true}
								data-hidden={receipt ? undefined : ""}
								data-tinted={stablecoinReceipt?.tint ? "" : undefined}
								style={
									stablecoinReceipt?.tint
										? ({
												"--senly-stablecoin-tint": stablecoinReceipt.tint,
											} as CSSProperties)
										: undefined
								}
								inert={!receipt}
							>
								<span className="senly-checkout__badge" aria-hidden="true">
									<CheckIcon />
								</span>
								<div className="senly-checkout__success-head">
									<h3
										ref={successTitleRef}
										className="senly-checkout__success-title"
										tabIndex={-1}
									>
										{successText}
									</h3>
									{successDescription ? (
										<p className="senly-checkout__success-description">
											{successDescription}
										</p>
									) : null}
								</div>
								<dl className="senly-checkout__details">
									<div className="senly-checkout__detail">
										<dt>{amountPaidLabel}</dt>
										<dd>{money(displayTotal)}</dd>
									</div>
									<div className="senly-checkout__detail">
										<dt>{CHECKOUT_DEFAULTS.paidWithLabel}</dt>
										<dd>
											{paymentMethodLabel ??
												stablecoinReceipt?.paidWith ??
												paidWith ??
												selectedMethod.label}
										</dd>
									</div>
									{reference ||
									clientReference ||
									stablecoinReceipt?.reference ? (
										<div className="senly-checkout__detail">
											<dt>{CHECKOUT_DEFAULTS.referenceLabel}</dt>
											<dd className="senly-checkout__mono" translate="no">
												{reference ??
													clientReference ??
													stablecoinReceipt?.reference}
											</dd>
										</div>
									) : null}
								</dl>
								{stablecoinReceipt?.explorerHref ? (
									<a
										className="senly-checkout__success-link"
										href={stablecoinReceipt.explorerHref}
										target="_blank"
										rel="noopener noreferrer"
									>
										{stablecoinReceipt.explorerLabel}
									</a>
								) : null}
								<button
									type="button"
									className="senly-checkout__continue"
									onClick={onContinue}
								>
									{continueLabel}
								</button>
							</div>
						) : null}
					</div>

					<footer className="senly-checkout__footer">
						{footer ?? (
							<span>
								Powered by <strong>Senly</strong>
							</span>
						)}
					</footer>
				</div>
			</div>
		</section>
	);
}

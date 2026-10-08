"use client";

import { cn } from "@senly/ui";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import type { FormEvent, ReactNode } from "react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { AnimatedNumber, type AnimatedNumberFormat } from "./animated-number";
import { useControllable } from "./internal/controllable";
import {
	DEFAULT_NETWORKS,
	maskPhone,
	validatePhone,
} from "./internal/mobile-money";

export type CheckoutStatus = "idle" | "processing" | "succeeded" | "failed";

export type CheckoutDiscountStatus = "idle" | "applying";

/** `payment` charges once; `subscription` starts a plan that renews until cancelled. */
export type CheckoutMode = "payment" | "subscription";

export type CheckoutMerchant = {
	name: string;
	/** Monochrome mark shown before the name; it inherits `currentColor`. */
	logo?: ReactNode;
};

export type CheckoutProduct = {
	name: ReactNode;
	description?: ReactNode;
};

export type CheckoutLineItem = {
	name: ReactNode;
	description?: ReactNode;
	quantity?: number;
	/** Optional 40px thumbnail, e.g. a product image; rows without one show text only. */
	image?: ReactNode;
	amount: ReactNode | number;
};

export type CheckoutSummaryRow = {
	label: ReactNode;
	value: ReactNode | number;
	emphasis?: boolean;
};

export type CheckoutDiscount = {
	code: string;
	amount: ReactNode | number;
	/** Muted line under the code, e.g. "20% off". */
	label?: ReactNode;
};

export type CheckoutNotice = {
	title: ReactNode;
	description?: ReactNode;
	action?: { label: ReactNode; href: string };
};

export type CheckoutNetwork = {
	id: string;
	label: string;
	/** Brand mark shown before the label and in the method row. */
	logo?: ReactNode;
};

export type CheckoutPaymentMethod = {
	id: string;
	kind: "mobile-money";
	label: ReactNode;
	/** Small icon before the label; mobile money defaults to a phone. */
	icon?: ReactNode;
	/** Mobile money networks the customer picks from, e.g. M-Pesa. */
	networks?: CheckoutNetwork[];
};

export type CheckoutPayment = {
	email: string;
	firstName: string;
	lastName: string;
	phoneNumber: string;
	business: boolean;
	paymentMethod: string;
	/** The chosen network's id, or null when the method has no networks. */
	network: string | null;
};

export type CheckoutProps = {
	merchant: CheckoutMerchant;
	/** Shows a back arrow before the merchant name, e.g. to return to the store. */
	onBack?: () => void;
	backLabel?: string;
	product: CheckoutProduct;
	/** Sets the default pay label ("Pay" or "Subscribe"), terms and success title. */
	mode?: CheckoutMode;
	/** Headline, e.g. a formatted price or "1 month free". */
	price: ReactNode | number;
	/** Muted text beside the headline, e.g. "per month". */
	priceNote?: ReactNode;
	items?: CheckoutLineItem[];
	/** Totals. The discount row is inserted before the first `emphasis` row. */
	summary?: CheckoutSummaryRow[];
	/** Amount shown as paid on the success view. */
	total: ReactNode | number;
	features?: ReactNode[];
	discount?: CheckoutDiscount;
	onApplyDiscount?: (code: string) => void;
	onRemoveDiscount?: () => void;
	discountStatus?: CheckoutDiscountStatus;
	/** Shown under the code input, which stays open; e.g. "This code isn't valid". */
	discountError?: ReactNode;
	/** Controlled code in the discount input. */
	discountCode?: string;
	defaultDiscountCode?: string;
	onDiscountCodeChange?: (code: string) => void;
	/** Controlled open state of the discount input row. */
	discountOpen?: boolean;
	onDiscountOpenChange?: (open: boolean) => void;
	/** Announced to screen readers when a discount is applied or removed. */
	discountAppliedMessage?: string;
	discountRemovedMessage?: string;
	discountLabel?: ReactNode;
	/** Accessible name of the applied discount row. */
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
	/** Methods the customer picks from; defaults to mobile money with Airtel Money and M-Pesa. */
	paymentMethods?: CheckoutPaymentMethod[];
	paymentMethod?: string;
	defaultPaymentMethod?: string;
	onPaymentMethodChange?: (id: string) => void;
	/** Defaults to the first network of the selected method. */
	network?: string;
	defaultNetwork?: string;
	onNetworkChange?: (id: string) => void;
	networkLabel?: ReactNode;
	allowBusiness?: boolean;
	businessLabel?: ReactNode;
	/** Defaults to "Pay", or "Subscribe" in subscription mode. */
	payLabel?: ReactNode;
	onPay?: (payment: CheckoutPayment) => void;
	/** Line under the button while the customer approves the prompt; defaults to naming their masked number. */
	processingLabel?: ReactNode;
	/** Pay button label while the payment is processing. */
	pendingLabel?: ReactNode;
	/** Accessible label of the Pay button once the payment succeeds. */
	paidLabel?: ReactNode;
	error?: ReactNode;
	retryLabel?: ReactNode;
	onRetry?: () => void;
	successTitle?: ReactNode;
	successDescription?: ReactNode;
	amountPaidLabel?: ReactNode;
	/** "Paid with" on the receipt; defaults to the chosen network, else the method's label. */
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
	/** Line under the Pay button; subscription mode has a default. */
	terms?: ReactNode;
	footer?: ReactNode;
	/** Legends of the form's two groups: email and name, then the payment method. */
	contactHeading?: ReactNode;
	paymentHeading?: ReactNode;
	/** Number format for numeric amounts. */
	format?: AnimatedNumberFormat;
	locales?: string;
	className?: string;
};

type FieldErrors = {
	email: string | null;
	firstName: string | null;
	lastName: string | null;
	phone: string | null;
};

const NO_ERRORS: FieldErrors = {
	email: null,
	firstName: null,
	lastName: null,
	phone: null,
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The button keeps its success check on screen this long before the receipt replaces the form. */
const RECEIPT_DELAY_MS = 1400;
/** Matches the success view's fade-out in checkout.css. */
const RECEIPT_EXIT_MS = 220;

function validateEmail(
	value: string,
	requiredMessage: string,
	invalidMessage: string,
): string | null {
	const trimmed = value.trim();
	if (!trimmed) return requiredMessage;
	if (!EMAIL_PATTERN.test(trimmed)) return invalidMessage;
	return null;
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
			<path d="M3.75 8.25l2.75 2.75 5.75-6" />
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

/** Spinner that closes into a ring, then a check draws inside it; only the ring spins. */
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

const DEFAULT_PAYMENT_METHODS: CheckoutPaymentMethod[] = [
	{
		id: "mobile-money",
		kind: "mobile-money",
		label: "Mobile money",
		networks: DEFAULT_NETWORKS,
	},
];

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
	backLabel = "Back",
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
	discountLabel = "Add discount code",
	discountRowLabel = "Discount",
	discountPlaceholder = "Discount code",
	applyLabel = "Apply",
	discountCode,
	defaultDiscountCode = "",
	onDiscountCodeChange,
	discountOpen,
	onDiscountOpenChange,
	discountAppliedMessage = "Discount applied",
	discountRemovedMessage = "Discount removed",
	notice,
	status = "idle",
	email,
	defaultEmail = "",
	onEmailChange,
	emailLabel = "Email",
	emailPlaceholder = "you@example.com",
	firstName,
	defaultFirstName = "",
	onFirstNameChange,
	firstNameLabel = "First name",
	lastName,
	defaultLastName = "",
	onLastNameChange,
	lastNameLabel = "Last name",
	phoneNumber,
	defaultPhoneNumber = "",
	onPhoneNumberChange,
	phoneLabel = "Phone number",
	phonePlaceholder = "07XX XXX XXX",
	paymentMethods,
	paymentMethod,
	defaultPaymentMethod = "",
	onPaymentMethodChange,
	network,
	defaultNetwork = "",
	onNetworkChange,
	networkLabel = "Network",
	allowBusiness = false,
	businessLabel = "I'm purchasing as a business",
	payLabel,
	onPay,
	processingLabel,
	pendingLabel = "Processing",
	paidLabel = "Paid",
	error,
	retryLabel = "Try again",
	onRetry,
	successTitle,
	successDescription,
	amountPaidLabel = "Amount paid",
	paymentMethodLabel,
	reference,
	continueLabel = "Continue",
	onContinue,
	emailRequiredMessage = "Enter your email.",
	emailInvalidMessage = "Enter a valid email address.",
	firstNameRequiredMessage = "Enter your first name.",
	lastNameRequiredMessage = "Enter your last name.",
	requiredMessage = "Enter your phone number.",
	invalidMessage = "Use digits, spaces and + only.",
	terms,
	footer,
	contactHeading = "Contact information",
	paymentHeading = "Payment method",
	format,
	locales,
	className,
}: CheckoutProps) {
	const money = (value: ReactNode | number) =>
		typeof value === "number" ? (
			<AnimatedNumber value={value} format={format} locales={locales} />
		) : (
			value
		);
	const id = useId();
	const titleId = `${id}-title`;
	const statusId = `${id}-status`;
	const discountId = `${id}-discount`;
	const discountPanelId = `${id}-discount-panel`;
	const discountErrorId = `${id}-discount-error`;
	const rootRef = useRef<HTMLElement>(null);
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
	const methods = paymentMethods?.length
		? paymentMethods
		: DEFAULT_PAYMENT_METHODS;
	const [methodId, setMethodId] = useControllable(
		paymentMethod,
		defaultPaymentMethod,
		onPaymentMethodChange,
	);
	const selectedMethod =
		methods.find((method) => method.id === methodId) ?? methods[0]!;
	const networks = selectedMethod.networks ?? [];
	const [networkId, setNetworkId] = useControllable(
		network,
		defaultNetwork,
		onNetworkChange,
	);
	// An id from another method (or none yet) falls back to this method's first network.
	const selectedNetwork =
		networks.find((option) => option.id === networkId) ?? networks[0];
	const [business, setBusiness] = useState(false);
	// What "Paid with" shows, taken at submit so a later network change or a mount at "succeeded" can't misreport it.
	const [paidWith, setPaidWith] = useState<ReactNode>(null);
	const [errors, setErrors] = useState<FieldErrors>(NO_ERRORS);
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
	// Keeps the last applied code and error so their rows can collapse after they clear.
	const [shownDiscount, setShownDiscount] = useState(discount);
	const [shownError, setShownError] = useState(discountError);
	const failed = status === "failed";
	const failureText = error ?? "The payment did not go through.";
	// Keeps the last failure so its row can collapse on retry instead of snapping shut.
	const [shownFailure, setShownFailure] = useState<ReactNode>(failureText);
	useEffect(() => {
		if (failed) setShownFailure(failureText);
	}, [failed, failureText]);
	const [announcement, setAnnouncement] = useState("");
	const [typing, setTyping] = useState(false);
	const hadDiscount = useRef(Boolean(discount));
	// Tracked from focus events because the row holding focus turns inert in the same commit that applies or removes the code.
	const focusInDiscount = useRef(false);
	const appliedCode = discount?.code;
	const visibleDiscount = discount ?? shownDiscount;

	useEffect(() => {
		if (discount) setShownDiscount(discount);
	}, [discount]);

	// Runs on the code appearing or clearing, not on every new discount object. A layout effect, so focus moves
	// to the row that just opened before the browser drops it from the row that went inert.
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

	// A code that changes while the input is unfocused (filled by the host) gets a drawn caret so the typing reads.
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

	// Inputs show the brand ring on focus unless the last input was a pointer, since `:focus-visible` also matches a
	// click into a text field. Typing in a field keeps pointer mode; Tab or keys elsewhere leave it.
	useEffect(() => {
		const root = rootRef.current;
		if (!root) return;
		const onPointer = (event: PointerEvent) => {
			root.setAttribute("data-pointer", "");
			const block = discountBlockRef.current;
			if (!(event.target instanceof Node && block?.contains(event.target)))
				focusInDiscount.current = false;
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Tab" || !(event.target instanceof HTMLInputElement))
				root.removeAttribute("data-pointer");
		};
		document.addEventListener("pointerdown", onPointer, true);
		document.addEventListener("keydown", onKey, true);
		return () => {
			document.removeEventListener("pointerdown", onPointer, true);
			document.removeEventListener("keydown", onKey, true);
		};
	}, []);

	const processing = status === "processing";
	const succeeded = status === "succeeded";
	const phase = succeeded ? "paid" : processing ? "pending" : "idle";
	const [receipt, setReceipt] = useState(succeeded);
	useEffect(() => {
		if (!succeeded) {
			setReceipt(false);
			return;
		}
		const timer = window.setTimeout(() => setReceipt(true), RECEIPT_DELAY_MS);
		return () => clearTimeout(timer);
	}, [succeeded]);
	// The receipt stays mounted while it fades out, so the form fades in over it rather than over an empty pane.
	const [receiptMounted, setReceiptMounted] = useState(receipt);
	useEffect(() => {
		if (receipt) {
			setReceiptMounted(true);
			return;
		}
		const timer = window.setTimeout(
			() => setReceiptMounted(false),
			RECEIPT_EXIT_MS,
		);
		return () => clearTimeout(timer);
	}, [receipt]);
	const payFocused = useRef(false);
	const successTitleRef = useRef<HTMLHeadingElement>(null);
	// The form goes inert as the receipt shows; a keyboard user on Pay lands on the receipt heading instead of <body>.
	useLayoutEffect(() => {
		if (receipt && payFocused.current) {
			payFocused.current = false;
			successTitleRef.current?.focus();
		}
	}, [receipt]);

	const applying = discountStatus === "applying";
	const revealOpen = discountOpenValue && !discount;
	const showAddDiscount = !revealOpen && !discount;
	// Once the payment starts, the summary is a record: the discount controls fade out and stop taking input.
	const discountLocked = processing || succeeded || receipt;
	const methodLocked = processing || succeeded;
	const subscription = mode === "subscription";
	const payText = payLabel ?? (subscription ? "Subscribe" : "Pay");
	const maskedPhone = phone.trim() ? maskPhone(phone) : null;
	const approveText =
		processingLabel ??
		(maskedPhone
			? `Approve the payment on your phone (${maskedPhone})`
			: "Approve the payment on your phone");
	const termsText =
		terms ??
		(subscription
			? `By subscribing, you authorize ${merchant.name} to charge you according to their terms until you cancel.`
			: null);
	const successText =
		successTitle ??
		(subscription ? "Subscription started" : "Payment successful");

	function handleSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (processing || succeeded) return;
		const next: FieldErrors = {
			email: validateEmail(
				emailValue,
				emailRequiredMessage,
				emailInvalidMessage,
			),
			firstName: firstNameValue.trim() ? null : firstNameRequiredMessage,
			lastName: lastNameValue.trim() ? null : lastNameRequiredMessage,
			phone:
				selectedMethod.kind === "mobile-money"
					? validatePhone(phone, requiredMessage, invalidMessage)
					: null,
		};
		setErrors(next);
		if (next.email || next.firstName || next.lastName || next.phone) return;
		onPay?.({
			email: emailValue.trim(),
			firstName: firstNameValue.trim(),
			lastName: lastNameValue.trim(),
			phoneNumber: phone.trim(),
			business,
			paymentMethod: selectedMethod.id,
			network: selectedNetwork?.id ?? null,
		});
		setPaidWith(selectedNetwork?.label ?? selectedMethod.label);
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
		key: keyof FieldErrors,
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
					disabled={processing}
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
	// Add, input and applied are stacked rows that open and close together on one curve, so the block's
	// height interpolates between them instead of jumping.
	const discountBlock = hasDiscount ? (
		<div
			ref={discountBlockRef}
			className="senly-checkout__discount"
			data-locked={discountLocked ? "" : undefined}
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
					inert={!showAddDiscount || discountLocked}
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
					inert={!revealOpen || discountLocked}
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
							<div
								className="senly-checkout__discount-code"
								inert={discountLocked}
							>
								<span className="senly-checkout__pill senly-checkout__chip">
									<TagIcon />
									<span className="senly-checkout__sr-only">
										{discountRowLabel}{" "}
									</span>
									<span className="senly-checkout__chip-code" translate="no">
										{visibleDiscount?.code}
									</span>
									{onRemoveDiscount ? (
										<button
											ref={discountRemoveRef}
											type="button"
											className="senly-checkout__chip-remove"
											aria-label={`Remove discount ${visibleDiscount?.code ?? ""}`}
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
								{visibleDiscount ? money(visibleDiscount.amount) : null}
							</span>
						</div>
					</div>
				</div>
			) : null}
		</div>
	) : null;

	const totalIndex = summary.findIndex((row) => row.emphasis);
	const discountAt = totalIndex === -1 ? summary.length : totalIndex;
	const rows = summary.map((row, index) => (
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
				disabled={methodLocked}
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
			ref={rootRef}
			className={cn("senly-checkout", className)}
			data-status={status}
			aria-labelledby={titleId}
		>
			<div className="senly-checkout__layout">
				<div className="senly-checkout__order">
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
						{merchant.logo ? (
							<span className="senly-checkout__logo">{merchant.logo}</span>
						) : null}
						<span className="senly-checkout__merchant-name">
							{merchant.name}
						</span>
					</header>

					<div
						className="senly-checkout__summary"
						data-thumbs={items.some((item) => item.image) ? "" : undefined}
					>
						<div className="senly-checkout__headline">
							<h2 id={titleId} className="senly-checkout__title">
								{subscription ? <>Subscribe to {product.name}</> : product.name}
							</h2>
							<p className="senly-checkout__price">
								<span className="senly-checkout__price-value">
									{money(price)}
								</span>
								{priceNote ? (
									<span className="senly-checkout__price-note">
										{priceNote}
									</span>
								) : null}
							</p>
							{product.description ? (
								<p className="senly-checkout__description">
									{product.description}
								</p>
							) : null}
						</div>

						{items.length > 0 ? (
							<ul className="senly-checkout__items">
								{items.map((item, index) => (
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
													{item.quantity ? `Qty ${item.quantity}` : null}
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

						{summary.length > 0 || discountBlock ? (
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
										{notice.action ? (
											<a
												className="senly-checkout__link"
												href={notice.action.href}
											>
												{notice.action.label}
											</a>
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
								<div className="senly-checkout__methods">
									{methods.map((method) => {
										const selected = method.id === selectedMethod.id;
										const icon =
											method.icon ??
											(method.kind === "mobile-money" ? <PhoneIcon /> : null);
										const logos =
											method.networks?.filter((option) => option.logo) ?? [];
										return (
											<div
												key={method.id}
												className="senly-checkout__method"
												data-selected={selected ? "" : undefined}
											>
												<label className="senly-checkout__method-header">
													<input
														type="radio"
														className="senly-checkout__method-radio"
														name={`${id}-method`}
														value={method.id}
														checked={selected}
														disabled={methodLocked}
														onChange={() => setMethodId(method.id)}
													/>
													{icon ? (
														<span className="senly-checkout__method-icon">
															{icon}
														</span>
													) : null}
													<span className="senly-checkout__method-label">
														{method.label}
													</span>
													{logos.length > 0 ? (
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
												{selected ? (
													<div className="senly-checkout__method-body">
														{networkField}
														{field("phone", phoneLabel, {
															value: phone,
															onChange: setPhone,
															type: "tel",
															inputMode: "tel",
															autoComplete: "tel",
															placeholder: phonePlaceholder,
														})}
													</div>
												) : null}
											</div>
										);
									})}
								</div>
								{allowBusiness ? (
									<label className="senly-checkout__check">
										<input
											type="checkbox"
											checked={business}
											disabled={processing}
											onChange={(event) => setBusiness(event.target.checked)}
										/>
										<span>{businessLabel}</span>
									</label>
								) : null}
							</fieldset>

							<div className="senly-checkout__submit">
								<button
									type="submit"
									className="senly-checkout__pay"
									data-phase={phase}
									aria-disabled={processing || succeeded ? true : undefined}
									onFocus={() => {
										payFocused.current = true;
									}}
									onBlur={(event) => {
										if (event.relatedTarget) payFocused.current = false;
									}}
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
									<span className="senly-checkout__pay-icon" aria-hidden="true">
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
									{processing ? approveText : succeeded ? successText : null}
								</p>
								{/* The failure sits above the terms so the mandate stays on screen during a retry; its row animates its height. */}
								<p className="senly-checkout__sr-only" role="alert">
									{failed ? failureText : null}
								</p>
								<div
									className="senly-checkout__collapse"
									data-open={failed ? "" : undefined}
									inert={!failed}
								>
									<div className="senly-checkout__collapse-inner">
										<p className="senly-checkout__failed">
											<span aria-hidden="true">
												{failed ? failureText : shownFailure}
											</span>
											{onRetry ? (
												<button
													type="button"
													className="senly-checkout__retry"
													onClick={onRetry}
												>
													{retryLabel}
												</button>
											) : null}
										</p>
									</div>
								</div>
								{/* The approval line and the terms share one cell, so the form never changes height while processing. */}
								<div
									className="senly-checkout__message"
									data-state={processing ? "approve" : "terms"}
								>
									<p
										className="senly-checkout__approve"
										aria-hidden="true"
										inert={!processing}
									>
										{approveText}
									</p>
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
						</form>

						{receipt || receiptMounted ? (
							<div
								className="senly-checkout__success"
								aria-hidden={receipt ? undefined : true}
								data-hidden={receipt ? undefined : ""}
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
										<dd>{money(total)}</dd>
									</div>
									<div className="senly-checkout__detail">
										<dt>Paid with</dt>
										<dd>
											{paymentMethodLabel ?? paidWith ?? selectedMethod.label}
										</dd>
									</div>
									{reference ? (
										<div className="senly-checkout__detail">
											<dt>Reference</dt>
											<dd className="senly-checkout__mono" translate="no">
												{reference}
											</dd>
										</div>
									) : null}
								</dl>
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

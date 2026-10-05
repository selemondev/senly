"use client";

import { cn } from "@senly/ui";
import type { FormEvent, ReactNode } from "react";
import {
	Fragment,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";

import { AnimatedNumber, type AnimatedNumberFormat } from "./animated-number";

export type CheckoutStatus = "idle" | "processing" | "succeeded" | "failed";

export type CheckoutDiscountStatus = "idle" | "applying";

export type CheckoutMerchant = {
	name: string;
	/** Merchant logo. Without one, a monogram tile of the name's first letter is shown. */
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
	/** 32px thumbnail. Without one, a neutral tile with a product glyph is shown. */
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
};

export type CheckoutNotice = {
	title: ReactNode;
	description?: ReactNode;
	action?: { label: ReactNode; href: string };
};

export type CheckoutPayment = {
	email: string;
	firstName: string;
	lastName: string;
	phoneNumber: string;
	business: boolean;
};

export type CheckoutProps = {
	merchant: CheckoutMerchant;
	product: CheckoutProduct;
	/** Headline, e.g. a formatted price or "1 month free". */
	price: ReactNode | number;
	/** Muted line under the headline, e.g. what is billed after a trial. */
	priceNote?: ReactNode;
	items?: CheckoutLineItem[];
	/** Totals. The discount row is inserted before the first `emphasis` row. */
	summary?: CheckoutSummaryRow[];
	/** Amount shown as paid on the success view; a number is also appended to the pay button. */
	total: ReactNode | number;
	features?: ReactNode[];
	discount?: CheckoutDiscount;
	onApplyDiscount?: (code: string) => void;
	onRemoveDiscount?: () => void;
	discountStatus?: CheckoutDiscountStatus;
	discountError?: ReactNode;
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
	allowBusiness?: boolean;
	businessLabel?: ReactNode;
	payLabel?: ReactNode;
	onPay?: (payment: CheckoutPayment) => void;
	processingLabel?: ReactNode;
	/** Short label the Pay button shows while the payment waits for approval. */
	pendingLabel?: ReactNode;
	/** Label the Pay button settles on before the receipt replaces the form. */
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
	terms?: ReactNode;
	footer?: ReactNode;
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

const PHONE_PATTERN = /^[+\d\s]+$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validatePhone(
	value: string,
	requiredMessage: string,
	invalidMessage: string,
): string | null {
	const trimmed = value.trim();
	if (!trimmed) return requiredMessage;
	if (!PHONE_PATTERN.test(trimmed) || !/\d/.test(trimmed))
		return invalidMessage;
	return null;
}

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

function ProductGlyph() {
	return (
		<svg
			className="senly-checkout__glyph"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinejoin="round"
			aria-hidden="true"
			focusable="false"
		>
			<path d="M12 3.25 19.75 7.5v9L12 20.75 4.25 16.5v-9L12 3.25Z" />
			<path d="M4.5 7.6 12 11.75l7.5-4.15M12 11.75v8.75" />
		</svg>
	);
}

function CheckIcon({ size = 22 }: { size?: number }) {
	return (
		<svg
			viewBox="0 0 24 24"
			width={size}
			height={size}
			fill="none"
			stroke="currentColor"
			strokeWidth="2.25"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			focusable="false"
		>
			<path d="M5 12.5l4.5 4.5L19 7.5" />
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
			width="12"
			height="12"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			aria-hidden="true"
			focusable="false"
		>
			<path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
		</svg>
	);
}

function TagIcon() {
	return (
		<svg
			viewBox="0 0 16 16"
			width="14"
			height="14"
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

function useControllable(
	value: string | undefined,
	defaultValue: string,
	onChange?: (next: string) => void,
) {
	const [inner, setInner] = useState(defaultValue);
	const controlled = value !== undefined;
	return [
		controlled ? value : inner,
		(next: string) => {
			if (!controlled) setInner(next);
			onChange?.(next);
		},
	] as const;
}

function Tile({ image, className }: { image?: ReactNode; className: string }) {
	return (
		<span className={className} aria-hidden={image ? undefined : true}>
			{image ?? <ProductGlyph />}
		</span>
	);
}

export function Checkout({
	merchant,
	product,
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
	allowBusiness = false,
	businessLabel = "I'm purchasing as a business",
	payLabel = "Pay",
	onPay,
	processingLabel = "Waiting for approval on your phone",
	pendingLabel = "Waiting for approval",
	paidLabel = "Paid",
	error,
	retryLabel = "Try again",
	onRetry,
	successTitle = "Payment successful",
	successDescription,
	amountPaidLabel = "Amount paid",
	paymentMethodLabel = "Mobile money",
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
	const discountInputRef = useRef<HTMLInputElement>(null);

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
	const [business, setBusiness] = useState(false);
	const [errors, setErrors] = useState<FieldErrors>(NO_ERRORS);
	const [discountOpen, setDiscountOpen] = useState(false);
	const [discountCode, setDiscountCode] = useState("");
	// Keeps the last applied code so its summary row can animate out after removal.
	const [shownDiscount, setShownDiscount] = useState(discount);

	useEffect(() => {
		if (discount) {
			setShownDiscount(discount);
			setDiscountOpen(false);
			setDiscountCode("");
		}
	}, [discount]);

	const processing = status === "processing";
	const succeeded = status === "succeeded";
	const phase = succeeded ? "paid" : processing ? "pending" : "idle";
	const payRef = useRef<HTMLButtonElement>(null);
	// The button holds "Paid" for a beat so the width change reads before the receipt swaps in.
	const [receipt, setReceipt] = useState(succeeded);
	useEffect(() => {
		if (!succeeded) {
			setReceipt(false);
			return;
		}
		const timer = window.setTimeout(() => setReceipt(true), 900);
		return () => clearTimeout(timer);
	}, [succeeded]);

	useLayoutEffect(() => {
		const button = payRef.current;
		if (!button) return;
		const fit = () => {
			const label = button.querySelector<HTMLElement>(
				`[data-pay-label="${button.dataset.phase}"]`,
			);
			if (!label) return;
			const { paddingLeft, paddingRight } = getComputedStyle(button);
			const width =
				label.offsetWidth + parseFloat(paddingLeft) + parseFloat(paddingRight);
			button.style.width = `${Math.ceil(width)}px`;
		};
		fit();
		if (!button.hasAttribute("data-sized")) {
			// First fit lands without a transition; later fits animate.
			requestAnimationFrame(() => button.setAttribute("data-sized", ""));
		}
		// Labels change size after fonts load and the amount ticks.
		const observer = new ResizeObserver(fit);
		for (const label of button.querySelectorAll("[data-pay-label]")) {
			observer.observe(label);
		}
		return () => observer.disconnect();
	});
	const applying = discountStatus === "applying";
	const revealOpen = discountOpen && !discount;

	function handleSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (processing) return;
		const next: FieldErrors = {
			email: validateEmail(
				emailValue,
				emailRequiredMessage,
				emailInvalidMessage,
			),
			firstName: firstNameValue.trim() ? null : firstNameRequiredMessage,
			lastName: lastNameValue.trim() ? null : lastNameRequiredMessage,
			phone: validatePhone(phone, requiredMessage, invalidMessage),
		};
		setErrors(next);
		if (next.email || next.firstName || next.lastName || next.phone) return;
		onPay?.({
			email: emailValue.trim(),
			firstName: firstNameValue.trim(),
			lastName: lastNameValue.trim(),
			phoneNumber: phone.trim(),
			business,
		});
	}

	function applyDiscount() {
		const code = discountCode.trim();
		if (!code || applying) return;
		onApplyDiscount?.(code);
	}

	function toggleDiscount() {
		const next = !discountOpen;
		setDiscountOpen(next);
		if (next) requestAnimationFrame(() => discountInputRef.current?.focus());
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

	const discountRow =
		shownDiscount && (onApplyDiscount || discount) ? (
			<div
				key="senly-discount"
				className="senly-checkout__row senly-checkout__row--discount"
				data-open={discount ? "" : undefined}
				aria-hidden={discount ? undefined : true}
			>
				<dt>
					{discountRowLabel}
					<span className="senly-checkout__row-code">{shownDiscount.code}</span>
				</dt>
				<dd>{money(shownDiscount.amount)}</dd>
			</div>
		) : null;
	const totalIndex = summary.findIndex((row) => row.emphasis);
	const discountAt = totalIndex === -1 ? summary.length : totalIndex;

	return (
		<section
			className={cn("senly-checkout", className)}
			data-status={status}
			aria-labelledby={titleId}
		>
			<div className="senly-checkout__layout">
				<div className="senly-checkout__summary">
					<header className="senly-checkout__merchant">
						<span className="senly-checkout__logo">
							{merchant.logo ?? (
								<span aria-hidden="true">
									{merchant.name.trim().charAt(0).toUpperCase()}
								</span>
							)}
						</span>
						<span className="senly-checkout__merchant-name">
							{merchant.name}
						</span>
					</header>

					<div className="senly-checkout__headline">
						<h2 id={titleId} className="senly-checkout__title">
							{product.name}
						</h2>
						<p className="senly-checkout__price">{money(price)}</p>
						{priceNote ? (
							<p className="senly-checkout__price-note">{priceNote}</p>
						) : null}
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
									<Tile image={item.image} className="senly-checkout__thumb" />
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

					{onApplyDiscount || discount ? (
						<div className="senly-checkout__discount">
							{discount ? (
								<div className="senly-checkout__chip">
									<TagIcon />
									<span className="senly-checkout__chip-code">
										{discount.code}
									</span>
									{onRemoveDiscount ? (
										<button
											type="button"
											className="senly-checkout__chip-remove"
											aria-label={`Remove discount ${discount.code}`}
											onClick={onRemoveDiscount}
										>
											<CloseIcon />
										</button>
									) : null}
								</div>
							) : (
								<>
									<button
										type="button"
										className="senly-checkout__discount-toggle"
										aria-expanded={revealOpen}
										aria-controls={discountPanelId}
										onClick={toggleDiscount}
									>
										<TagIcon />
										{discountLabel}
									</button>
									<div
										id={discountPanelId}
										className="senly-checkout__reveal"
										data-open={revealOpen ? "" : undefined}
										inert={!revealOpen}
									>
										<div className="senly-checkout__reveal-inner">
											<div className="senly-checkout__discount-form">
												<label
													htmlFor={discountId}
													className="senly-checkout__sr-only"
												>
													{discountPlaceholder}
												</label>
												<input
													ref={discountInputRef}
													id={discountId}
													className="senly-checkout__input senly-checkout__input--discount"
													placeholder={discountPlaceholder}
													value={discountCode}
													autoComplete="off"
													spellCheck={false}
													aria-invalid={discountError ? true : undefined}
													aria-describedby={
														discountError ? discountErrorId : undefined
													}
													onChange={(event) =>
														setDiscountCode(event.target.value)
													}
													onKeyDown={(event) => {
														if (event.key === "Enter") {
															event.preventDefault();
															applyDiscount();
														}
														if (event.key === "Escape") setDiscountOpen(false);
													}}
												/>
												<button
													type="button"
													className="senly-checkout__apply"
													data-busy={applying ? "" : undefined}
													aria-busy={applying || undefined}
													disabled={!discountCode.trim() && !applying}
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
											{discountError ? (
												<p
													id={discountErrorId}
													className="senly-checkout__field-error"
													role="alert"
												>
													{discountError}
												</p>
											) : null}
										</div>
									</div>
								</>
							)}
						</div>
					) : null}

					{summary.length > 0 || discountRow ? (
						<dl className="senly-checkout__rows">
							{summary.map((row, index) => (
								<Fragment key={index}>
									{index === discountAt ? discountRow : null}
									<div
										className="senly-checkout__row"
										data-emphasis={row.emphasis ? "" : undefined}
									>
										<dt>{row.label}</dt>
										<dd>{money(row.value)}</dd>
									</div>
								</Fragment>
							))}
							{discountAt === summary.length ? discountRow : null}
						</dl>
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

				<div className="senly-checkout__pane">
					{succeeded && receipt ? (
						<div className="senly-checkout__success" role="status">
							<span className="senly-checkout__badge" aria-hidden="true">
								<CheckIcon />
							</span>
							<div className="senly-checkout__success-head">
								<p className="senly-checkout__success-title">{successTitle}</p>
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
									<dd>{paymentMethodLabel}</dd>
								</div>
								{reference ? (
									<div className="senly-checkout__detail">
										<dt>Reference</dt>
										<dd className="senly-checkout__mono">{reference}</dd>
									</div>
								) : null}
							</dl>
							<button
								type="button"
								className="senly-checkout__pay"
								onClick={onContinue}
							>
								{continueLabel}
							</button>
						</div>
					) : (
						<form
							className="senly-checkout__form"
							noValidate
							onSubmit={handleSubmit}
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

							<div className="senly-checkout__fields">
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
								{field("phone", phoneLabel, {
									value: phone,
									onChange: setPhone,
									type: "tel",
									inputMode: "tel",
									autoComplete: "tel",
									placeholder: phonePlaceholder,
								})}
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
							</div>

							<div className="senly-checkout__submit">
								<button
									ref={payRef}
									type="submit"
									className="senly-checkout__pay"
									data-phase={phase}
									data-busy={processing ? "" : undefined}
									disabled={processing || succeeded}
									aria-describedby={statusId}
								>
									<span
										className="senly-checkout__pay-label"
										data-pay-label="idle"
										aria-hidden={phase !== "idle"}
									>
										{payLabel}
										{typeof total === "number" ? <> {money(total)}</> : null}
									</span>
									<span
										className="senly-checkout__pay-label"
										data-pay-label="pending"
										aria-hidden={phase !== "pending"}
									>
										<span className="senly-checkout__spinner" />
										{pendingLabel}
									</span>
									<span
										className="senly-checkout__pay-label"
										data-pay-label="paid"
										aria-hidden={phase !== "paid"}
									>
										<CheckIcon size={14} />
										{paidLabel}
									</span>
								</button>
								<p
									id={statusId}
									className="senly-checkout__status"
									role="status"
									aria-live="polite"
								>
									{processing ? processingLabel : null}
								</p>
								{status === "failed" ? (
									<p
										className="senly-checkout__status senly-checkout__status--failed"
										role="alert"
									>
										<span>{error ?? "The payment did not go through."}</span>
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
								) : null}
							</div>

							{terms ? <p className="senly-checkout__terms">{terms}</p> : null}
						</form>
					)}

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

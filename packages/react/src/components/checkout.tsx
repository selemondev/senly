"use client";

import { cn } from "@senly/ui";
import { Button } from "@senly/ui/button";
import { Input } from "@senly/ui/input";
import type { FormEvent, ReactNode } from "react";
import { useId, useState } from "react";

export type CheckoutStatus = "idle" | "processing" | "succeeded" | "failed";

export type CheckoutLineItem = {
	label: string;
	detail?: string;
	amount: ReactNode;
};

export type CheckoutMerchant = {
	name: string;
	logo?: ReactNode;
};

export type CheckoutProps = {
	merchant: CheckoutMerchant;
	title?: ReactNode;
	description?: ReactNode;
	lineItems?: CheckoutLineItem[];
	total: ReactNode;
	totalLabel?: ReactNode;
	status?: CheckoutStatus;
	phoneNumber?: string;
	defaultPhoneNumber?: string;
	onPhoneNumberChange?: (phoneNumber: string) => void;
	phoneLabel?: ReactNode;
	phonePlaceholder?: string;
	payLabel?: ReactNode;
	onPay?: (phoneNumber: string) => void;
	processingLabel?: ReactNode;
	processingHint?: ReactNode;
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
	requiredMessage?: string;
	invalidMessage?: string;
	footer?: ReactNode;
	className?: string;
};

const PHONE_PATTERN = /^[+\d\s]+$/;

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

function CheckIcon() {
	return (
		<svg
			viewBox="0 0 24 24"
			width="20"
			height="20"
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

function AlertIcon() {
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
			<path d="M8 4.75v3.75M8 11.1v.15" />
		</svg>
	);
}

function LockIcon() {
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
			<rect x="3.25" y="7" width="9.5" height="6.5" rx="1.5" />
			<path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
		</svg>
	);
}

export function Checkout({
	merchant,
	title,
	description,
	lineItems = [],
	total,
	totalLabel = "Total due today",
	amountPaidLabel = "Amount paid",
	status = "idle",
	phoneNumber,
	defaultPhoneNumber = "",
	onPhoneNumberChange,
	phoneLabel = "Phone number",
	phonePlaceholder = "Phone number",
	payLabel = "Pay",
	onPay,
	processingLabel = "Waiting for approval",
	processingHint = "Approve the request on your phone",
	error,
	retryLabel = "Try again",
	onRetry,
	successTitle = "Payment successful",
	successDescription,
	paymentMethodLabel = "Mobile money",
	reference,
	continueLabel = "Continue",
	onContinue,
	requiredMessage = "Enter your phone number.",
	invalidMessage = "Use digits, spaces and + only.",
	footer,
	className,
}: CheckoutProps) {
	const id = useId();
	const phoneId = `${id}-phone`;
	const errorId = `${id}-phone-error`;
	const hintId = `${id}-hint`;
	const titleId = `${id}-title`;

	const [uncontrolledPhone, setUncontrolledPhone] =
		useState(defaultPhoneNumber);
	const isControlled = phoneNumber !== undefined;
	const phone = isControlled ? phoneNumber : uncontrolledPhone;
	const [fieldError, setFieldError] = useState<string | null>(null);

	const processing = status === "processing";

	function handlePhoneChange(value: string) {
		if (!isControlled) setUncontrolledPhone(value);
		if (fieldError) setFieldError(null);
		onPhoneNumberChange?.(value);
	}

	function handleSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (processing) return;
		const message = validatePhone(phone, requiredMessage, invalidMessage);
		setFieldError(message);
		if (message) return;
		onPay?.(phone.trim());
	}

	return (
		<section
			className={cn("senly-checkout", className)}
			data-status={status}
			aria-labelledby={titleId}
		>
			<div className="senly-checkout__body">
				<header className="senly-checkout__merchant">
					{merchant.logo ? (
						<span className="senly-checkout__logo">{merchant.logo}</span>
					) : null}
					<span className="senly-checkout__merchant-name">{merchant.name}</span>
				</header>

				{status === "succeeded" ? (
					<div className="senly-checkout__success" role="status">
						<span className="senly-checkout__badge" aria-hidden="true">
							<CheckIcon />
						</span>
						<h2 id={titleId} className="senly-checkout__success-title">
							{successTitle}
						</h2>
						{successDescription ? (
							<p className="senly-checkout__description">
								{successDescription}
							</p>
						) : null}
						<dl className="senly-checkout__details">
							<div className="senly-checkout__detail">
								<dt>{amountPaidLabel}</dt>
								<dd>{total}</dd>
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
						<Button
							className="senly-checkout__action"
							size="lg"
							onClick={onContinue}
						>
							{continueLabel}
						</Button>
					</div>
				) : (
					<>
						<div className="senly-checkout__intro">
							<h2 id={titleId} className="senly-checkout__title">
								{title ?? merchant.name}
							</h2>
							{description ? (
								<p className="senly-checkout__description">{description}</p>
							) : null}
						</div>

						{lineItems.length > 0 ? (
							<ul className="senly-checkout__items">
								{lineItems.map((item, index) => (
									<li
										key={`${item.label}-${index}`}
										className="senly-checkout__item"
									>
										<span className="senly-checkout__item-text">
											<span className="senly-checkout__item-label">
												{item.label}
											</span>
											{item.detail ? (
												<span className="senly-checkout__item-detail">
													{item.detail}
												</span>
											) : null}
										</span>
										<span className="senly-checkout__amount">
											{item.amount}
										</span>
									</li>
								))}
							</ul>
						) : null}

						<div className="senly-checkout__total">
							<span>{totalLabel}</span>
							<span className="senly-checkout__amount">{total}</span>
						</div>

						<form
							className="senly-checkout__form"
							noValidate
							onSubmit={handleSubmit}
						>
							<div className="senly-checkout__field">
								<label htmlFor={phoneId} className="senly-checkout__label">
									{phoneLabel}
								</label>
								<Input
									id={phoneId}
									type="tel"
									inputMode="tel"
									autoComplete="tel"
									placeholder={phonePlaceholder}
									value={phone}
									disabled={processing}
									aria-invalid={fieldError ? true : undefined}
									aria-describedby={fieldError ? errorId : undefined}
									onChange={(event) => handlePhoneChange(event.target.value)}
									className="senly-checkout__input"
								/>
								{fieldError ? (
									<p id={errorId} className="senly-checkout__field-error">
										{fieldError}
									</p>
								) : null}
							</div>

							{status === "failed" ? (
								<div className="senly-checkout__alert" role="alert">
									<AlertIcon />
									<div className="senly-checkout__alert-body">
										<p className="senly-checkout__alert-text">
											{error ?? "The payment did not go through."}
										</p>
										{onRetry ? (
											<button
												type="button"
												className="senly-checkout__retry"
												onClick={onRetry}
											>
												{retryLabel}
											</button>
										) : null}
									</div>
								</div>
							) : null}

							<Button
								type="submit"
								size="lg"
								className="senly-checkout__action"
								disabled={processing}
								aria-describedby={processing ? hintId : undefined}
							>
								{processing ? (
									<>
										<span
											className="senly-checkout__spinner"
											aria-hidden="true"
										/>
										{processingLabel}
									</>
								) : (
									payLabel
								)}
							</Button>

							<p
								id={hintId}
								className="senly-checkout__hint"
								role="status"
								aria-live="polite"
							>
								{processing ? processingHint : null}
							</p>
						</form>
					</>
				)}
			</div>

			<footer className="senly-checkout__footer">
				{footer ?? (
					<>
						<LockIcon />
						<span>
							Secured by <strong>Senly</strong>
						</span>
					</>
				)}
			</footer>
		</section>
	);
}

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
import type { CheckoutNetwork } from "./checkout";
import { useControllable } from "./internal/controllable";
import {
	DEFAULT_NETWORKS,
	maskPhone,
	validatePhone,
} from "./internal/mobile-money";
import { fill, plural } from "./internal/template";
import { WARNING_RATIO } from "./internal/usage";

export type PrepaidCreditsStatus =
	| "idle"
	| "processing"
	| "succeeded"
	| "failed";

export type PrepaidCreditsTopUpStatus = "succeeded" | "pending" | "failed";

/** A past top-up; `network` is a network id from `networks`, or a label shown as is. */
export type PrepaidCreditsTopUp = {
	id: string;
	date: ReactNode;
	amount: number;
	network: string;
	status: PrepaidCreditsTopUpStatus;
};

export type PrepaidCreditsTopUpRequest = {
	amount: number;
	/** The chosen network's id. */
	network: string;
	phoneNumber: string;
};

export type PrepaidCreditsLabels = {
	title: ReactNode;
	balance: ReactNode;
	/** Text after the meter; `{baseline}` is the formatted baseline, e.g. "of KES 2,600 average monthly spend". */
	baseline: string;
	/** Shown when the balance covers less than a day of usage. */
	daysLeftNone: string;
	/** `{count}` is the number of whole days the balance covers. */
	daysLeftOne: string;
	/** `{count}` is the number of whole days the balance covers. */
	daysLeftOther: string;
	lowBalance: ReactNode;
	noBalance: ReactNode;
	topUpTitle: ReactNode;
	amount: ReactNode;
	customAmount: ReactNode;
	customAmountPlaceholder: string;
	network: ReactNode;
	phone: ReactNode;
	phonePlaceholder: string;
	/** Shown under the button before a top-up starts; the approval line replaces it while processing. */
	hint: ReactNode;
	submit: ReactNode;
	processing: ReactNode;
	succeeded: string;
	/** Shown while the customer approves the prompt; `{amount}` is formatted and `{phone}` masked. */
	approve: string;
	/** `approve` while the phone field is empty; `{amount}` is replaced. */
	approveNoPhone: string;
	successTitle: ReactNode;
	amountAdded: ReactNode;
	newBalance: ReactNode;
	paidWith: ReactNode;
	reference: ReactNode;
	done: ReactNode;
	failed: ReactNode;
	retry: ReactNode;
	amountRequired: string;
	amountInvalid: string;
	/** `{min}` is the formatted minimum. */
	amountMin: string;
	/** `{max}` is the formatted maximum. */
	amountMax: string;
	phoneRequired: string;
	phoneInvalid: string;
	history: ReactNode;
	historyEmpty: ReactNode;
	historyDate: ReactNode;
	historyNetwork: ReactNode;
	historyAmount: ReactNode;
	historyStatus: ReactNode;
	topUpStatus: Record<PrepaidCreditsTopUpStatus, string>;
};

export type PrepaidCreditsProps = {
	/** Current credit balance, in the currency of `format`. */
	balance: number;
	/** What the meter measures the balance against, e.g. average monthly spend. Hides the meter when unset. */
	baseline?: number;
	/** Average spend per day; shows the estimated days left. */
	dailyUsage?: number;
	/** Balance at or below which the card turns amber. Defaults to 20% of `baseline`. */
	lowBalanceThreshold?: number;
	/** Amount presets offered as a radio group. */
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
	/** Called from the success view; the host usually sets `status` back to "idle". */
	onDone?: () => void;
	/** Failure message; defaults to `labels.failed`. */
	error?: ReactNode;
	/** Payment reference shown after a successful top-up. */
	reference?: string;
	/** Recent top-ups, newest first. Omit to hide the list. */
	history?: PrepaidCreditsTopUp[];
	format?: AnimatedNumberFormat;
	locales?: string;
	labels?: Partial<PrepaidCreditsLabels>;
	className?: string;
};

type BalanceTone = "default" | "warning" | "critical";

const DEFAULT_PRESETS = [500, 1000, 2500, 5000];
const AMOUNT_PATTERN = /^\d+(\.\d{1,2})?$/;
/** The button keeps its success check on screen this long before the receipt replaces the form. */
const RECEIPT_DELAY_MS = 1400;
const CUSTOM = "custom";

const DEFAULT_LABELS: PrepaidCreditsLabels = {
	title: "Prepaid credits",
	balance: "Credit balance",
	baseline: "of {baseline} average monthly spend",
	daysLeftNone: "Less than a day left at current usage",
	daysLeftOne: "About {count} day left at current usage",
	daysLeftOther: "About {count} days left at current usage",
	lowBalance: "Balance is running low. Top up to keep services running.",
	noBalance: "No credits left. Top up to resume usage.",
	topUpTitle: "Top up",
	amount: "Amount",
	customAmount: "Other amount",
	customAmountPlaceholder: "Enter amount",
	network: "Network",
	phone: "Phone number",
	phonePlaceholder: "07XX XXX XXX",
	hint: "A payment prompt is sent to this phone number.",
	submit: "Top up",
	processing: "Processing",
	succeeded: "Topped up",
	approve: "Approve the {amount} top-up on your phone ({phone})",
	approveNoPhone: "Approve the {amount} top-up on your phone",
	successTitle: "Top-up complete",
	amountAdded: "Amount added",
	newBalance: "New balance",
	paidWith: "Paid with",
	reference: "Reference",
	done: "Done",
	failed: "The top-up did not go through.",
	retry: "Try again",
	amountRequired: "Choose or enter an amount.",
	amountInvalid: "Enter the amount in digits.",
	amountMin: "Enter at least {min}.",
	amountMax: "Enter {max} or less.",
	phoneRequired: "Enter your phone number.",
	phoneInvalid: "Use digits, spaces and + only.",
	history: "Recent top-ups",
	historyEmpty: "No top-ups yet.",
	historyDate: "Date",
	historyNetwork: "Network",
	historyAmount: "Amount",
	historyStatus: "Status",
	topUpStatus: { succeeded: "Completed", pending: "Pending", failed: "Failed" },
};

/** Digits with optional thousands separators and up to two decimals; null when empty or unreadable. */
function parseAmount(value: string): number | null {
	const compact = value.replace(/[\s,]/g, "");
	if (!AMOUNT_PATTERN.test(compact)) return null;
	return Number(compact);
}

function balanceTone(balance: number, threshold: number | undefined) {
	if (balance <= 0) return "critical";
	if (threshold !== undefined && balance <= threshold) return "warning";
	return "default";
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
			<path d="M8 4.75v4M8 10.9v.15" />
		</svg>
	);
}

/** Spinner that closes into a ring, then a check draws inside it; only the ring spins. */
function SubmitIcon() {
	return (
		<>
			<svg
				className="senly-prepaid-credits__submit-ring"
				viewBox="0 0 16 16"
				fill="none"
				stroke="currentColor"
				strokeWidth="1"
				strokeLinecap="round"
				aria-hidden="true"
				focusable="false"
			>
				<circle
					className="senly-prepaid-credits__submit-arc"
					cx="8"
					cy="8"
					r="7"
				/>
			</svg>
			<svg
				className="senly-prepaid-credits__submit-tick"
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
					className="senly-prepaid-credits__submit-check"
					d="M5.25 8.25l1.9 1.9 3.6-3.9"
				/>
			</svg>
		</>
	);
}

function NetworkOption({ network }: { network: CheckoutNetwork }) {
	return (
		<span className="senly-prepaid-credits__network">
			{network.logo ? (
				<span
					className="senly-prepaid-credits__network-logo"
					aria-hidden="true"
				>
					{network.logo}
				</span>
			) : null}
			<span className="senly-prepaid-credits__network-label">
				{network.label}
			</span>
		</span>
	);
}

/** Prepaid credit balance with a gauge against a baseline, and a mobile money top-up form. */
export function PrepaidCredits({
	balance,
	baseline,
	dailyUsage,
	lowBalanceThreshold,
	presets = DEFAULT_PRESETS,
	defaultAmount,
	onAmountChange,
	minAmount,
	maxAmount,
	networks: networksProp,
	network,
	defaultNetwork = "",
	onNetworkChange,
	phoneNumber,
	defaultPhoneNumber = "",
	onPhoneNumberChange,
	status = "idle",
	onTopUp,
	onRetry,
	onDone,
	error,
	reference,
	history,
	format,
	locales,
	labels: labelsProp,
	className,
}: PrepaidCreditsProps) {
	const labels = { ...DEFAULT_LABELS, ...labelsProp };
	const id = useId();
	const titleId = `${id}-title`;
	const formTitleId = `${id}-form-title`;
	const historyTitleId = `${id}-history-title`;
	const balanceLabelId = `${id}-balance-label`;
	const statusId = `${id}-status`;
	const customId = `${id}-custom`;
	const customErrorId = `${id}-custom-error`;
	const phoneId = `${id}-phone`;
	const phoneErrorId = `${id}-phone-error`;
	const networkLabelId = `${id}-network-label`;
	const networkTriggerId = `${id}-network`;

	const formatter = new Intl.NumberFormat(locales, format);
	const formatMoney = (value: number) => formatter.format(value);
	const currency = formatter
		.formatToParts(0)
		.find((part) => part.type === "currency")?.value;
	const money = (value: number) => (
		<AnimatedNumber value={value} format={format} locales={locales} />
	);

	const defaultIsPreset =
		defaultAmount !== undefined && presets.includes(defaultAmount);
	const [choice, setChoice] = useState(() =>
		defaultAmount === undefined
			? presets.length > 1
				? String(presets[1])
				: presets.length === 1
					? String(presets[0])
					: CUSTOM
			: defaultIsPreset
				? String(defaultAmount)
				: CUSTOM,
	);
	const [customValue, setCustomValue] = useState(
		defaultAmount !== undefined && !defaultIsPreset
			? String(defaultAmount)
			: "",
	);
	const amount = choice === CUSTOM ? parseAmount(customValue) : Number(choice);

	const networks = networksProp?.length ? networksProp : DEFAULT_NETWORKS;
	const [networkId, setNetworkId] = useControllable(
		network,
		defaultNetwork,
		onNetworkChange,
	);
	const selectedNetwork =
		networks.find((option) => option.id === networkId) ?? networks[0]!;
	const [phone, setPhone] = useControllable(
		phoneNumber,
		defaultPhoneNumber,
		onPhoneNumberChange,
	);

	const [amountError, setAmountError] = useState<string | null>(null);
	const [phoneError, setPhoneError] = useState<string | null>(null);
	// What the receipt reports, taken at submit so later edits can't change it.
	const [submitted, setSubmitted] = useState<{
		request: PrepaidCreditsTopUpRequest;
		networkLabel: string;
	} | null>(null);

	const processing = status === "processing";
	const succeeded = status === "succeeded";
	const failed = status === "failed";
	const locked = processing || succeeded;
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

	const submitRef = useRef<HTMLButtonElement>(null);
	const successRef = useRef<HTMLDivElement>(null);
	const successTitleRef = useRef<HTMLHeadingElement>(null);
	const submitFocused = useRef(false);
	const focusInReceipt = useRef(false);
	// The form goes inert as the receipt shows, and back again on Done; keyboard focus follows the visible view.
	useLayoutEffect(() => {
		if (receipt && submitFocused.current) {
			submitFocused.current = false;
			successTitleRef.current?.focus();
		}
		if (!receipt && focusInReceipt.current) {
			focusInReceipt.current = false;
			submitRef.current?.focus();
		}
	}, [receipt]);

	// Amber once 80% of the baseline is spent, the same share that turns a usage meter amber.
	const threshold =
		lowBalanceThreshold ??
		(baseline !== undefined && baseline > 0
			? baseline * (1 - WARNING_RATIO)
			: undefined);
	const tone: BalanceTone = balanceTone(balance, threshold);
	const showMeter = baseline !== undefined && baseline > 0;
	const ratio = showMeter ? Math.min(Math.max(balance / baseline, 0), 1) : 0;
	const baselineText = showMeter
		? fill(labels.baseline, { baseline: formatMoney(baseline) })
		: null;
	// At zero the low-balance note says it all, so the estimate hides.
	const days =
		dailyUsage !== undefined && dailyUsage > 0 && balance > 0
			? Math.floor(balance / dailyUsage)
			: null;
	const daysText =
		days === null
			? null
			: days === 0
				? labels.daysLeftNone
				: fill(
						plural(
							new Intl.PluralRules(locales),
							days,
							labels.daysLeftOne,
							labels.daysLeftOther,
						),
						{ count: new Intl.NumberFormat(locales).format(days) },
					);

	const approveAmount = formatMoney(submitted?.request.amount ?? amount ?? 0);
	const approveText = phone.trim()
		? fill(labels.approve, { amount: approveAmount, phone: maskPhone(phone) })
		: fill(labels.approveNoPhone, { amount: approveAmount });
	const failureText = error ?? labels.failed;

	function validateAmount(value: number | null): string | null {
		if (choice === CUSTOM && !customValue.trim()) return labels.amountRequired;
		if (value === null) return labels.amountInvalid;
		if (value <= 0) return labels.amountRequired;
		if (minAmount !== undefined && value < minAmount)
			return fill(labels.amountMin, { min: formatMoney(minAmount) });
		if (maxAmount !== undefined && value > maxAmount)
			return fill(labels.amountMax, { max: formatMoney(maxAmount) });
		return null;
	}

	function submit(request: PrepaidCreditsTopUpRequest, networkLabel: string) {
		setSubmitted({ request, networkLabel });
		onTopUp?.(request);
	}

	function handleSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (locked) return;
		const nextAmountError = validateAmount(amount);
		const nextPhoneError = validatePhone(
			phone,
			labels.phoneRequired,
			labels.phoneInvalid,
		);
		setAmountError(nextAmountError);
		setPhoneError(nextPhoneError);
		if (nextAmountError || nextPhoneError || amount === null) {
			if (nextAmountError && choice === CUSTOM)
				document.getElementById(customId)?.focus();
			else if (nextPhoneError) document.getElementById(phoneId)?.focus();
			return;
		}
		submit(
			{
				amount,
				network: selectedNetwork.id,
				phoneNumber: phone.trim(),
			},
			selectedNetwork.label,
		);
	}

	function retry() {
		if (onRetry) {
			onRetry();
			return;
		}
		if (submitted) submit(submitted.request, submitted.networkLabel);
	}

	function choosePreset(value: number) {
		setChoice(String(value));
		setCustomValue("");
		setAmountError(null);
		onAmountChange?.(value);
	}

	function changeCustom(value: string) {
		setChoice(CUSTOM);
		setCustomValue(value);
		setAmountError(null);
		onAmountChange?.(parseAmount(value));
	}

	return (
		<section
			className={cn("senly-prepaid-credits", className)}
			data-tone={tone}
			data-status={status}
			aria-labelledby={titleId}
		>
			<div className="senly-prepaid-credits__layout">
				<div className="senly-prepaid-credits__balance">
					<h2 id={titleId} className="senly-prepaid-credits__title">
						{labels.title}
					</h2>
					<div className="senly-prepaid-credits__figure">
						<p
							id={balanceLabelId}
							className="senly-prepaid-credits__balance-label"
						>
							{labels.balance}
						</p>
						<p className="senly-prepaid-credits__amount">{money(balance)}</p>
					</div>
					{showMeter ? (
						<div className="senly-prepaid-credits__gauge">
							<div
								role="meter"
								aria-labelledby={balanceLabelId}
								aria-valuemin={0}
								aria-valuemax={baseline}
								aria-valuenow={Math.min(Math.max(balance, 0), baseline)}
								aria-valuetext={`${formatMoney(balance)} ${baselineText}`}
								className="senly-prepaid-credits__track"
							>
								<div
									className="senly-prepaid-credits__indicator"
									style={{ width: `${ratio * 100}%` }}
								/>
							</div>
							<p className="senly-prepaid-credits__baseline">{baselineText}</p>
						</div>
					) : null}
					{daysText !== null ? (
						<p className="senly-prepaid-credits__days">{daysText}</p>
					) : null}
					{tone !== "default" ? (
						<p className="senly-prepaid-credits__note">
							<AlertIcon />
							<span>
								{tone === "critical" ? labels.noBalance : labels.lowBalance}
							</span>
						</p>
					) : null}
				</div>

				<div className="senly-prepaid-credits__topup">
					<form
						className="senly-prepaid-credits__form"
						aria-labelledby={formTitleId}
						noValidate
						onSubmit={handleSubmit}
						data-hidden={receipt ? "" : undefined}
						inert={receipt}
					>
						<h3 id={formTitleId} className="senly-prepaid-credits__heading">
							{labels.topUpTitle}
						</h3>

						<fieldset className="senly-prepaid-credits__amounts">
							<legend className="senly-prepaid-credits__label">
								{labels.amount}
							</legend>
							{presets.length > 0 ? (
								<div className="senly-prepaid-credits__presets">
									{presets.map((value) => (
										<label
											key={value}
											className="senly-prepaid-credits__preset"
										>
											<input
												type="radio"
												className="senly-prepaid-credits__preset-radio"
												name={`${id}-amount`}
												value={value}
												checked={choice === String(value)}
												disabled={locked}
												onChange={() => choosePreset(value)}
											/>
											<span className="senly-prepaid-credits__preset-text">
												{formatMoney(value)}
											</span>
										</label>
									))}
								</div>
							) : null}
							<div className="senly-prepaid-credits__field">
								<label
									htmlFor={customId}
									className="senly-prepaid-credits__label"
								>
									{labels.customAmount}
								</label>
								<div
									className="senly-prepaid-credits__input-wrap"
									data-active={choice === CUSTOM ? "" : undefined}
								>
									{currency ? (
										<span
											className="senly-prepaid-credits__affix"
											aria-hidden="true"
										>
											{currency}
										</span>
									) : null}
									<input
										id={customId}
										type="text"
										inputMode="decimal"
										autoComplete="off"
										className="senly-prepaid-credits__input"
										placeholder={labels.customAmountPlaceholder}
										value={customValue}
										disabled={locked}
										aria-invalid={amountError ? true : undefined}
										aria-describedby={amountError ? customErrorId : undefined}
										onChange={(event) => changeCustom(event.target.value)}
									/>
								</div>
								{amountError ? (
									<p
										id={customErrorId}
										className="senly-prepaid-credits__field-error"
									>
										{amountError}
									</p>
								) : null}
							</div>
						</fieldset>

						<div className="senly-prepaid-credits__field">
							<label
								id={networkLabelId}
								htmlFor={networkTriggerId}
								className="senly-prepaid-credits__label"
							>
								{labels.network}
							</label>
							<Select
								value={selectedNetwork.id}
								onValueChange={(next) => {
									if (next) setNetworkId(next);
								}}
								disabled={locked}
							>
								<SelectTrigger
									id={networkTriggerId}
									aria-labelledby={networkLabelId}
									className="senly-prepaid-credits__select"
								>
									<SelectValue className="senly-prepaid-credits__select-value">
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
											className="senly-prepaid-credits__select-item"
										>
											<NetworkOption network={option} />
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>

						<div className="senly-prepaid-credits__field">
							<label htmlFor={phoneId} className="senly-prepaid-credits__label">
								{labels.phone}
							</label>
							<input
								id={phoneId}
								type="tel"
								inputMode="tel"
								autoComplete="tel"
								className="senly-prepaid-credits__input senly-prepaid-credits__input--boxed"
								placeholder={labels.phonePlaceholder}
								value={phone}
								disabled={locked}
								aria-invalid={phoneError ? true : undefined}
								aria-describedby={phoneError ? phoneErrorId : undefined}
								onChange={(event) => {
									setPhone(event.target.value);
									if (phoneError) setPhoneError(null);
								}}
							/>
							{phoneError ? (
								<p
									id={phoneErrorId}
									className="senly-prepaid-credits__field-error"
								>
									{phoneError}
								</p>
							) : null}
						</div>

						<div className="senly-prepaid-credits__actions">
							<button
								ref={submitRef}
								type="submit"
								className="senly-prepaid-credits__submit"
								data-phase={phase}
								aria-disabled={locked ? true : undefined}
								aria-describedby={statusId}
								onFocus={() => {
									submitFocused.current = true;
								}}
								onBlur={(event) => {
									if (event.relatedTarget) submitFocused.current = false;
								}}
							>
								<span
									className="senly-prepaid-credits__submit-label"
									data-label="idle"
									aria-hidden={phase !== "idle"}
								>
									{labels.submit}
									{amount !== null && amount > 0 ? <> {money(amount)}</> : null}
								</span>
								<span
									className="senly-prepaid-credits__submit-label"
									data-label="pending"
									aria-hidden={phase !== "pending"}
								>
									{labels.processing}
								</span>
								<span
									className="senly-prepaid-credits__sr-only"
									aria-hidden={phase !== "paid"}
								>
									{labels.succeeded}
								</span>
								<span
									className="senly-prepaid-credits__submit-icon"
									aria-hidden="true"
								>
									<span className="senly-prepaid-credits__submit-icon-scale">
										<SubmitIcon />
									</span>
								</span>
							</button>
							<p
								id={statusId}
								className="senly-prepaid-credits__sr-only"
								role="status"
								aria-live="polite"
							>
								{processing ? approveText : succeeded ? labels.succeeded : null}
							</p>
							<p className="senly-prepaid-credits__sr-only" role="alert">
								{failed ? failureText : null}
							</p>
							{failed ? (
								<p className="senly-prepaid-credits__failed">
									<span aria-hidden="true">{failureText}</span>
									{onRetry || submitted ? (
										<button
											type="button"
											className="senly-prepaid-credits__retry"
											onClick={retry}
										>
											{labels.retry}
										</button>
									) : null}
								</p>
							) : null}
							{/* The hint and the approval line share one cell, so the form keeps its height while processing. */}
							<div
								className="senly-prepaid-credits__message"
								data-state={processing ? "approve" : "hint"}
							>
								<p
									className="senly-prepaid-credits__approve"
									aria-hidden="true"
								>
									{approveText}
								</p>
								<p
									className="senly-prepaid-credits__hint"
									aria-hidden={processing ? true : undefined}
								>
									{labels.hint}
								</p>
							</div>
						</div>
					</form>

					{receipt ? (
						<div
							ref={successRef}
							className="senly-prepaid-credits__success"
							onFocus={() => {
								focusInReceipt.current = true;
							}}
							onBlur={(event) => {
								if (
									event.relatedTarget instanceof Node &&
									!successRef.current?.contains(event.relatedTarget)
								)
									focusInReceipt.current = false;
							}}
						>
							<span className="senly-prepaid-credits__badge" aria-hidden="true">
								<CheckIcon />
							</span>
							<h3
								ref={successTitleRef}
								className="senly-prepaid-credits__success-title"
								tabIndex={-1}
							>
								{labels.successTitle}
							</h3>
							<dl className="senly-prepaid-credits__details">
								{submitted ? (
									<div className="senly-prepaid-credits__detail">
										<dt>{labels.amountAdded}</dt>
										<dd>{formatMoney(submitted.request.amount)}</dd>
									</div>
								) : null}
								<div className="senly-prepaid-credits__detail">
									<dt>{labels.newBalance}</dt>
									<dd>{money(balance)}</dd>
								</div>
								{submitted ? (
									<div className="senly-prepaid-credits__detail">
										<dt>{labels.paidWith}</dt>
										<dd>{submitted.networkLabel}</dd>
									</div>
								) : null}
								{reference ? (
									<div className="senly-prepaid-credits__detail">
										<dt>{labels.reference}</dt>
										<dd className="senly-prepaid-credits__mono" translate="no">
											{reference}
										</dd>
									</div>
								) : null}
							</dl>
							<button
								type="button"
								className="senly-prepaid-credits__done"
								onClick={onDone}
							>
								{labels.done}
							</button>
						</div>
					) : null}
				</div>
			</div>

			{history ? (
				<div className="senly-prepaid-credits__history">
					<h3 id={historyTitleId} className="senly-prepaid-credits__heading">
						{labels.history}
					</h3>
					{history.length === 0 ? (
						<p className="senly-prepaid-credits__empty">
							{labels.historyEmpty}
						</p>
					) : (
						<table
							className="senly-prepaid-credits__table"
							aria-labelledby={historyTitleId}
						>
							<thead>
								<tr>
									<th scope="col">{labels.historyDate}</th>
									<th scope="col">{labels.historyNetwork}</th>
									<th scope="col" data-align="end">
										{labels.historyAmount}
									</th>
									<th scope="col" data-align="end">
										{labels.historyStatus}
									</th>
								</tr>
							</thead>
							<tbody>
								{history.map((entry) => {
									const option = networks.find(
										(item) => item.id === entry.network,
									);
									return (
										<tr key={entry.id}>
											<td className="senly-prepaid-credits__date">
												{entry.date}
											</td>
											<td>
												{option ? (
													<NetworkOption network={option} />
												) : (
													entry.network
												)}
											</td>
											<td
												data-align="end"
												className="senly-prepaid-credits__money"
											>
												{formatMoney(entry.amount)}
											</td>
											<td data-align="end">
												<span
													className="senly-prepaid-credits__status"
													data-status={entry.status}
												>
													{labels.topUpStatus[entry.status]}
												</span>
											</td>
										</tr>
									);
								})}
							</tbody>
						</table>
					)}
				</div>
			) : null}
		</section>
	);
}

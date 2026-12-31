import { Alert, AlertDescription, AlertTitle } from "@senly/ui/react/alert";
import { Button, buttonVariants } from "@senly/ui/react/button";
import { Checkbox } from "@senly/ui/react/checkbox";
import {
	Field,
	FieldControl,
	FieldDescription,
	FieldError,
	FieldLabel,
} from "@senly/ui/react/field";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
	InputGroupText,
} from "@senly/ui/react/input-group";
import { RadioGroup, RadioGroupItem } from "@senly/ui/react/radio-group";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/react/select";
import {
	Sheet,
	SheetClose,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
} from "@senly/ui/react/sheet";
import { Textarea } from "@senly/ui/react/textarea";
import { toast } from "@senly/ui/react/toast";
import { Link, useNavigate } from "@tanstack/react-router";
import { useId, useMemo, useState } from "react";
import type { ChangeEvent, ReactElement } from "react";

import {
	allowsRefundMode,
	allowsRefundStep,
	operatorActorSchema,
	refundReasonInputSchema,
} from "../../../../src/lanes/domain/contract";
import type {
	RefundCreateInput,
	RefundCreateMode,
	RefundFull,
	RefundReasonInput,
	RefundScreeningResult,
	RefundSummary,
	RefundTarget,
	RefundTransferStatus,
} from "../../../../src/lanes/domain/contract";
import { verdictErrors } from "../../components/field-errors";
import { databaseRowSearch } from "../../components/open-in-database";
import { SheetError } from "../../components/sheet-error";
import { useWriteDialog } from "../../components/use-write-dialog";
import { WriteForm } from "../../components/write-form";
import { formatDateTime, formatMoney } from "../../lib/domain-format";
import { REFUND_REASON_LABELS } from "../../lib/domain-labels";
import {
	majorText,
	positiveAmountFormat,
	toMinorUnits,
} from "../../lib/money-input";
import {
	useAttachRefundTransaction,
	useCreateRefund,
	useStartRefund,
} from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { DiscardGuard } from "../customers/write";
import { RefundStatusBadge } from "./state";

export const EXCHANGE_WARNING =
	"This address may belong to an exchange. A refund sent to an exchange address may not reach the customer. The destination has to be confirmed with the customer.";

export const REFUND_TRANSFER_STATUS_LABELS: Record<
	RefundTransferStatus,
	string
> = {
	awaiting_approval: "Awaiting approval",
	awaiting_transfer: "Awaiting transfer",
	checking: "Checking",
	verified: "Verified",
	rejected: "Rejected",
	missing: "Not found",
};

export const REFUND_SCREENING_LABELS: Record<RefundScreeningResult, string> = {
	clear: "Clear",
	review: "Held for review",
	unavailable: "Screening unavailable",
};

export type RefundFormValues = {
	mode: RefundCreateMode;
	amount: string;
	reason: RefundReasonInput | "";
	reference: string;
	providerReference: string;
	actor: string;
	destination: string;
	destinationOverride: boolean;
	repeatChecked: boolean;
	description: string;
};

export type RefundFormErrors = {
	amount?: string;
	reason?: string;
	reference?: string;
	providerReference?: string;
	actor?: string;
	destination?: string;
	destinationOverride?: string;
	repeatChecked?: string;
	description?: string;
};

export type RefundFormContext = {
	paymentIntentId: string;
	currency: string;
	target: RefundTarget;
	existingRefunds: ReadonlyArray<RefundSummary>;
};

export const REFUND_UNAVAILABLE =
	"The payment provider has no configured refund option";

export const refundDisabledReason = (
	target: RefundTarget | null,
): string | null => {
	if (target === null) return REFUND_UNAVAILABLE;
	if (target.refundable === 0) return "This payment is fully refunded";
	if (target.strictStep && target.refundable < target.step)
		return "The remaining amount is below the provider’s refund increment";
	return null;
};

export const emptyRefundForm = (
	target: RefundTarget,
	currency: string,
): RefundFormValues => ({
	mode: target.mode,
	amount:
		target.refundable > 0 &&
		allowsRefundStep(target, target.mode, target.refundable)
			? majorText(target.refundable, currency)
			: "",
	reason: "",
	reference: "",
	providerReference: "",
	actor: "",
	destination: "",
	destinationOverride: false,
	repeatChecked: false,
	description: "",
});

export const hasUnknownOutcomeReference = (
	refunds: ReadonlyArray<
		Pick<RefundSummary, "reference" | "sendStatus" | "status">
	>,
	reference: string,
): boolean => {
	const trimmed = reference.trim();
	if (trimmed === "") return false;
	return refunds.some(
		(refund) =>
			refund.reference === trimmed &&
			(refund.sendStatus === "outcome_unknown" ||
				refund.status.toLowerCase() === "outcome_unknown"),
	);
};

export const destinationNeedsOverride = (
	values: Pick<RefundFormValues, "mode" | "destination">,
	payer: string | null,
): boolean => {
	const destination = values.destination.trim();
	return (
		values.mode === "recorded" && destination !== "" && destination !== payer
	);
};

export const lookAlikeRefunds = (
	values: Pick<RefundFormValues, "mode" | "amount" | "destination">,
	context: Pick<RefundFormContext, "currency" | "existingRefunds">,
): RefundSummary[] => {
	const amount = toMinorUnits(values.amount, context.currency);
	if (amount === null) return [];
	const destination = values.destination.trim();
	return context.existingRefunds.filter(
		(refund) =>
			refund.status !== "FAILED" &&
			refund.status !== "CANCELED" &&
			refund.amount === amount &&
			refund.currency === context.currency &&
			(values.mode !== "recorded" || refund.destination === destination),
	);
};

export const validateRefundForm = (
	values: RefundFormValues,
	context: RefundFormContext,
):
	| { state: "invalid"; errors: RefundFormErrors }
	| { state: "ready"; input: RefundCreateInput } => {
	const errors: RefundFormErrors = {};
	const { target, currency } = context;
	if (!allowsRefundMode(target, values.mode))
		return {
			state: "invalid",
			errors: { amount: "This refund mode is no longer available." },
		};
	const amount = toMinorUnits(values.amount, currency);
	if (amount === null || amount <= 0) {
		errors.amount = positiveAmountFormat(currency);
	} else if (amount > target.refundable) {
		errors.amount = `Enter at most ${formatMoney(target.refundable, currency)}, the amount left to refund`;
	} else if (!target.partialRefunds && amount !== target.refundable) {
		errors.amount = "Only a full refund is available.";
	} else if (!allowsRefundStep(target, values.mode, amount)) {
		const step = formatMoney(target.step, currency);
		errors.amount = target.strictStep
			? `Enter a multiple of ${step}`
			: `Enter a multiple of ${step}, or the full ${formatMoney(target.refundable, currency)}`;
	}
	if (values.description.trim().length > 500)
		errors.description = "Use 500 characters or fewer.";
	const reference = values.reference.trim();
	if (values.mode === "provider" && reference.length > 100)
		errors.reference = "Use 100 characters or fewer.";
	if (
		values.mode === "provider" &&
		hasUnknownOutcomeReference(context.existingRefunds, reference)
	) {
		errors.reference =
			"A refund with this reference has an unknown start outcome and cannot be started again.";
	}
	const providerReference = values.providerReference.trim();
	if (values.mode === "external_reversal" && providerReference.length > 255)
		errors.providerReference = "Use 255 characters or fewer.";
	if (values.mode === "external_reversal" && providerReference === "") {
		errors.providerReference =
			"Enter the provider's transaction ID for the reversal.";
	}
	const actor = operatorActorSchema.safeParse(values.actor);
	if (values.mode !== "provider" && !actor.success) {
		errors.actor =
			actor.error.issues[0]?.message ?? "Enter your operator name.";
	}
	const destination = values.destination.trim();
	if (values.mode === "recorded") {
		if (values.reason === "") {
			errors.reason = "Choose why the payment is refunded.";
		}
		if (destination.length > 255) {
			errors.destination = "Use 255 characters or fewer.";
		} else if (destination === "") {
			errors.destination =
				"Enter the address the customer confirmed for this refund.";
		} else if (
			destinationNeedsOverride(values, target.payer) &&
			!values.destinationOverride
		) {
			errors.destinationOverride =
				"Tick this to send the refund to an address other than the one that paid.";
		}
	}
	if (lookAlikeRefunds(values, context).length > 0 && !values.repeatChecked) {
		errors.repeatChecked = "Tick this after checking the refunds above.";
	}
	if (Object.keys(errors).length > 0 || amount === null) {
		return { state: "invalid", errors };
	}
	const input: RefundCreateInput = {
		paymentIntentId: context.paymentIntentId,
		mode: values.mode,
	};
	if (target.partialRefunds) input.amount = amount;
	if (values.reason !== "") input.reason = values.reason;
	const description = values.description.trim();
	if (description !== "") input.description = description;
	if (values.mode === "provider" && reference !== "") {
		input.reference = reference;
	}
	if (values.mode === "external_reversal") {
		input.providerReference = providerReference;
	}
	if (values.mode !== "provider" && actor.success) input.actor = actor.data;
	if (values.mode === "recorded") {
		input.destination = destination;
		if (
			values.destinationOverride &&
			destinationNeedsOverride(values, target.payer)
		) {
			input.destinationOverride = true;
		}
	}
	return { state: "ready", input };
};

const isProviderMode = (
	value: unknown,
): value is "provider" | "external_reversal" =>
	value === "provider" || value === "external_reversal";

const REASON_ITEMS: Record<RefundReasonInput, string> = {
	REQUESTED_BY_CUSTOMER: REFUND_REASON_LABELS.REQUESTED_BY_CUSTOMER ?? "",
	DUPLICATE: REFUND_REASON_LABELS.DUPLICATE ?? "",
	FRAUDULENT: REFUND_REASON_LABELS.FRAUDULENT ?? "",
	OTHER: REFUND_REASON_LABELS.OTHER ?? "",
};

type RefundSheetProps = {
	paymentIntentId: string;
	currency: string;
	target: RefundTarget | null;
	existingRefunds: ReadonlyArray<RefundSummary>;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onRecorded: (refund: RefundFull) => void;
};

export const RefundCreateSheet = ({
	target,
	...props
}: RefundSheetProps): ReactElement | null =>
	target === null || refundDisabledReason(target) ? null : (
		<RefundForm
			key={`${props.paymentIntentId}:${target.mode}`}
			{...props}
			target={target}
		/>
	);

const RefundForm = ({
	paymentIntentId,
	currency,
	target,
	existingRefunds,
	open,
	onOpenChange,
	onRecorded,
}: RefundSheetProps & { target: RefundTarget }): ReactElement => {
	const client = useDomainClient();
	const navigate = useNavigate();
	const create = useCreateRefund(client, open ? "inline" : "toast");
	const start = useStartRefund(client);
	const context = useMemo<RefundFormContext>(
		() => ({ paymentIntentId, currency, target, existingRefunds }),
		[paymentIntentId, currency, target, existingRefunds],
	);
	const initial = emptyRefundForm(target, currency);
	const [values, setValues] = useState<RefundFormValues>(initial);
	const dirty =
		values.mode !== initial.mode ||
		values.repeatChecked ||
		values.amount !== initial.amount ||
		values.reason !== "" ||
		values.reference !== "" ||
		values.providerReference !== "" ||
		values.actor !== "" ||
		values.destination !== "" ||
		values.description !== "";
	const check = useMemo(
		() => (next: RefundFormValues) =>
			verdictErrors(validateRefundForm(next, context), {}),
		[context],
	);
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty,
		values,
		check,
		noErrors: {},
		resetRequests: create.reset,
		seed: () => setValues(initial),
		clearForm: () => setValues(initial),
	});
	const { errors, setErrors, pending } = dialog;
	const modeLabel = useId();
	const amountId = useId();
	const reasonId = useId();
	const referenceId = useId();
	const providerReferenceId = useId();
	const actorId = useId();
	const destinationId = useId();
	const descriptionId = useId();
	const network = target.networkName ?? "the network";
	const recorded = values.mode === "recorded";
	const needsOverride = destinationNeedsOverride(values, target.payer);
	const lookAlikes = lookAlikeRefunds(values, context);

	const update = (patch: Partial<RefundFormValues>): void => {
		dialog.dismissFailure();
		setValues((current) => {
			const next = { ...current, ...patch };
			const changedTarget =
				next.mode !== current.mode || next.destination !== current.destination;
			if (changedTarget) next.destinationOverride = false;
			if (changedTarget || next.amount !== current.amount)
				next.repeatChecked = false;
			return next;
		});
		dialog.edited();
	};

	const submit = (): void => {
		if (pending) return;
		const verdict = validateRefundForm(values, context);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			return;
		}
		setErrors({});
		if (!dialog.submitted()) return;
		create.mutate(
			{ ...verdict.input, idempotencyKey: dialog.idempotencyKey },
			{
				onSuccess: (detail) => {
					const money = formatMoney(
						detail.refund.amount,
						detail.refund.currency,
					);
					if (values.mode === "recorded") {
						toast.success({ title: "Refund created", description: money });
						dialog.succeeded(() => {
							if (
								detail.refund.supportedMode === "recorded" &&
								(detail.refund.transferStatus === "awaiting_transfer" ||
									detail.refund.transferStatus === "awaiting_approval")
							)
								onRecorded(detail.refund);
							else
								void navigate({
									to: "/refunds/$id",
									params: { id: detail.refund.id },
								});
						});
						return;
					}
					if (values.mode === "external_reversal") {
						toast.success({ title: "Reversal recorded", description: money });
						dialog.succeeded(() => {
							void navigate({
								to: "/refunds/$id",
								params: { id: detail.refund.id },
							});
						});
						return;
					}
					dialog.succeeded(() => {
						start.mutate(detail.refund.id, {
							onSuccess: () =>
								toast.success({ title: "Refund started", description: money }),
							onSettled: () => {
								void navigate({
									to: "/refunds/$id",
									params: { id: detail.refund.id },
								});
							},
						});
					});
				},
				onError: () => dialog.failed(),
			},
		);
	};

	return (
		<Sheet {...dialog.sheet}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>
						{recorded ? "Create refund · Step 1 of 2" : "Create refund"}
					</SheetTitle>
					<SheetDescription>
						{recorded
							? `Record the refund first. In step 2, send it on ${network} and attach the transfer.`
							: `Refund up to ${formatMoney(target.refundable, currency)} through ${network}.`}
					</SheetDescription>
				</SheetHeader>
				<WriteForm submit={submit} explicit>
					<div className="customer-sheet__body">
						<div className="customer-sheet__section">
							{target.externalReversal ? (
								<div className="domain-write__choice">
									<span id={modeLabel} className="domain-write__choice-label">
										Refund mode
									</span>
									<RadioGroup
										aria-labelledby={modeLabel}
										value={values.mode}
										disabled={pending}
										onValueChange={(next) => {
											if (isProviderMode(next)) update({ mode: next });
										}}
									>
										<label className="price-sheet__check">
											<RadioGroupItem value="provider" />
											{`Send through ${network}`}
										</label>
										<label className="price-sheet__check">
											<RadioGroupItem value="external_reversal" />
											Record a reversal made outside Senly
										</label>
									</RadioGroup>
								</div>
							) : null}

							<Field
								name="amount"
								invalid={errors.amount !== undefined}
								required
							>
								<FieldLabel htmlFor={amountId}>Amount</FieldLabel>
								<InputGroup>
									<FieldControl
										render={<InputGroupInput />}
										id={amountId}
										inputMode="decimal"
										readOnly={!target.partialRefunds}
										value={
											target.partialRefunds
												? values.amount
												: "Full remaining balance"
										}
										disabled={pending}
										autoComplete="off"
										spellCheck={false}
										onChange={(event: ChangeEvent<HTMLInputElement>) =>
											update({ amount: event.target.value })
										}
									/>
									<InputGroupAddon>
										<InputGroupText>{currency}</InputGroupText>
									</InputGroupAddon>
								</InputGroup>
								<FieldDescription>
									{!target.partialRefunds
										? `Up to ${formatMoney(target.refundable, currency)}, after credits and previous refunds.`
										: target.step > 1 && values.mode !== "external_reversal"
											? `${formatMoney(target.refundable, currency)} left to refund. ${target.strictStep ? "Each refund" : "A partial refund"} is a multiple of ${formatMoney(target.step, currency)}.`
											: `${formatMoney(target.refundable, currency)} left to refund.`}
								</FieldDescription>
								<FieldError match={errors.amount !== undefined}>
									{errors.amount}
								</FieldError>
							</Field>

							<Field
								name="reason"
								invalid={errors.reason !== undefined}
								required={recorded}
							>
								<FieldLabel id={reasonId}>
									{recorded ? "Reason" : "Reason (optional)"}
								</FieldLabel>
								<Select
									items={REASON_ITEMS}
									value={values.reason === "" ? null : values.reason}
									disabled={pending}
									onValueChange={(next: unknown) => {
										const parsed = refundReasonInputSchema.safeParse(next);
										if (parsed.success) update({ reason: parsed.data });
									}}
								>
									<SelectTrigger aria-labelledby={reasonId}>
										<SelectValue placeholder="Choose a reason" />
									</SelectTrigger>
									<SelectContent>
										{Object.entries(REASON_ITEMS).map(([value, label]) => (
											<SelectItem key={value} value={value}>
												{label}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
								<FieldError match={errors.reason !== undefined}>
									{errors.reason}
								</FieldError>
							</Field>

							{values.mode === "provider" ? (
								<Field
									name="reference"
									invalid={errors.reference !== undefined}
								>
									<FieldLabel htmlFor={referenceId}>
										Reference (optional)
									</FieldLabel>
									<FieldControl
										id={referenceId}
										value={values.reference}
										disabled={pending}
										autoComplete="off"
										spellCheck={false}
										onChange={(event: ChangeEvent<HTMLInputElement>) =>
											update({ reference: event.target.value })
										}
									/>
									<FieldDescription>
										Reusing a reference whose start outcome is unknown is
										refused.
									</FieldDescription>
									<FieldError match={errors.reference !== undefined}>
										{errors.reference}
									</FieldError>
								</Field>
							) : null}

							{values.mode === "external_reversal" ? (
								<Field
									name="providerReference"
									invalid={errors.providerReference !== undefined}
									required
								>
									<FieldLabel htmlFor={providerReferenceId}>
										Reversal transaction ID
									</FieldLabel>
									<FieldControl
										id={providerReferenceId}
										value={values.providerReference}
										disabled={pending}
										autoComplete="off"
										spellCheck={false}
										translate="no"
										onChange={(event: ChangeEvent<HTMLInputElement>) =>
											update({ providerReference: event.target.value })
										}
									/>
									<FieldError match={errors.providerReference !== undefined}>
										{errors.providerReference}
									</FieldError>
								</Field>
							) : null}
						</div>

						{recorded ? (
							<div className="customer-sheet__section">
								<h3 className="customer-sheet__section-title">Destination</h3>
								<div className="refund-sheet__payer">
									<span className="domain-write__choice-label">Paid from</span>
									<span className="refund-sheet__address" translate="no">
										{target.payer ?? "No paying address is on record"}
									</span>
									<span>{EXCHANGE_WARNING}</span>
								</div>
								<Field
									name="destination"
									invalid={errors.destination !== undefined}
									required
								>
									<FieldLabel htmlFor={destinationId}>
										Destination address
									</FieldLabel>
									<FieldControl
										id={destinationId}
										value={values.destination}
										disabled={pending}
										autoComplete="off"
										spellCheck={false}
										translate="no"
										onChange={(event: ChangeEvent<HTMLInputElement>) =>
											update({ destination: event.target.value })
										}
									/>
									<FieldDescription>
										Paste the address the customer confirmed. Senly never fills
										it in.
									</FieldDescription>
									<FieldError match={errors.destination !== undefined}>
										{errors.destination}
									</FieldError>
								</Field>
								{needsOverride ? (
									<Field
										name="destinationOverride"
										required
										invalid={errors.destinationOverride !== undefined}
									>
										<FieldLabel className="price-sheet__check">
											<Checkbox
												checked={values.destinationOverride}
												aria-required="true"
												aria-invalid={
													errors.destinationOverride !== undefined || undefined
												}
												disabled={pending}
												onCheckedChange={(destinationOverride: boolean) =>
													update({ destinationOverride })
												}
											/>
											<span>
												Send to an address other than the one that paid
											</span>
										</FieldLabel>
										<FieldDescription>
											A second operator then has to approve the refund.
										</FieldDescription>
										<FieldError
											match={errors.destinationOverride !== undefined}
										>
											{errors.destinationOverride}
										</FieldError>
									</Field>
								) : null}
							</div>
						) : null}

						{lookAlikes.length > 0 ? (
							<div className="customer-sheet__section">
								<h3 className="customer-sheet__section-title">
									Possible repeat
								</h3>
								<p className="refund-sheet__lead">
									{lookAlikes.length === 1
										? "This payment already has a refund with the same amount and destination."
										: `This payment already has ${lookAlikes.length} refunds with the same amount and destination.`}
								</p>
								<ul
									className="refund-sheet__matches"
									aria-label="Refunds like this one"
								>
									{lookAlikes.map((refund) => (
										<li key={refund.id}>
											<Link
												className="domain-field__link"
												to="/refunds/$id"
												params={{ id: refund.id }}
											>
												{formatMoney(refund.amount, refund.currency)}
											</Link>
											<RefundStatusBadge refund={refund} />
											<span>{formatDateTime(refund.createdAt)}</span>
										</li>
									))}
								</ul>
								<Field
									name="repeatChecked"
									required
									invalid={errors.repeatChecked !== undefined}
								>
									<FieldLabel className="price-sheet__check">
										<Checkbox
											checked={values.repeatChecked}
											aria-required="true"
											aria-invalid={
												errors.repeatChecked !== undefined || undefined
											}
											disabled={pending}
											onCheckedChange={(repeatChecked: boolean) =>
												update({ repeatChecked })
											}
										/>
										<span>
											I checked these refunds and this is a new refund
										</span>
									</FieldLabel>
									<FieldError match={errors.repeatChecked !== undefined}>
										{errors.repeatChecked}
									</FieldError>
								</Field>
							</div>
						) : null}

						<div className="customer-sheet__section">
							{values.mode === "provider" ? null : (
								<Field
									name="actor"
									invalid={errors.actor !== undefined}
									required
								>
									<FieldLabel htmlFor={actorId}>Operator name</FieldLabel>
									<FieldControl
										id={actorId}
										value={values.actor}
										disabled={pending}
										autoComplete="off"
										spellCheck={false}
										onChange={(event: ChangeEvent<HTMLInputElement>) =>
											update({ actor: event.target.value })
										}
									/>
									<FieldDescription>
										Saved in the audit log. A refund at or above the high-value
										limit waits for a second operator.
									</FieldDescription>
									<FieldError match={errors.actor !== undefined}>
										{errors.actor}
									</FieldError>
								</Field>
							)}
							<Field
								name="description"
								invalid={errors.description !== undefined}
							>
								<FieldLabel htmlFor={descriptionId}>
									Description (optional)
								</FieldLabel>
								<Textarea
									id={descriptionId}
									aria-invalid={errors.description !== undefined || undefined}
									aria-describedby={
										errors.description ? `${descriptionId}-error` : undefined
									}
									rows={3}
									value={values.description}
									disabled={pending}
									onChange={(event) =>
										update({ description: event.target.value })
									}
								/>
								<FieldError
									id={`${descriptionId}-error`}
									match={errors.description !== undefined}
								>
									{errors.description}
								</FieldError>
							</Field>
						</div>
						<SheetError error={create.error} />
					</div>
					<SheetFooter>
						<SheetClose render={<Button variant="outline" size="sm" />}>
							Cancel
						</SheetClose>
						<Button size="sm" pending={pending} type="submit">
							{values.mode === "provider"
								? "Start refund"
								: values.mode === "external_reversal"
									? "Record reversal"
									: "Create refund"}
						</Button>
					</SheetFooter>
				</WriteForm>
				<DiscardGuard {...dialog.discardGuard} />
			</SheetContent>
		</Sheet>
	);
};

export const RefundApprovalLink = ({
	approvalId,
}: {
	approvalId: string;
}): ReactElement => (
	<Link
		to="/database/$table"
		params={{ table: "operator_approvals" }}
		search={databaseRowSearch(approvalId)}
		className={buttonVariants({ variant: "outline", size: "sm" })}
	>
		Open approval
	</Link>
);

export const refundApprovalText = (
	refund: Pick<RefundFull, "screeningResult" | "destinationOverride">,
): string => {
	const why =
		refund.screeningResult === "review"
			? "Destination screening held this refund for review."
			: refund.screeningResult === "unavailable"
				? "Destination screening did not answer, so this refund is held."
				: refund.destinationOverride
					? "The destination is not the address that paid."
					: "The amount is at or above the high-value limit.";
	return `${why} Another operator approves it, or you approve it yourself after 24 hours. Attaching a transfer waits until then.`;
};

const transferErrors = (
	reference: string,
): Pick<RefundFormErrors, "reference"> => {
	const trimmed = reference.trim();
	if (trimmed.length > 255)
		return { reference: "Use 255 characters or fewer." };
	if (trimmed === "") {
		return {
			reference: "Enter the transaction reference of the transfer you sent.",
		};
	}
	return {};
};

export const RefundTransferSheet = ({
	refund,
	open,
	onOpenChange,
	step = false,
}: {
	refund: RefundFull;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	step?: boolean;
}): ReactElement => {
	const client = useDomainClient();
	const navigate = useNavigate();
	const attach = useAttachRefundTransaction(
		client,
		refund.id,
		open ? "inline" : "toast",
	);
	const [reference, setReference] = useState("");
	const [sourceOverride, setSourceOverride] = useState(false);
	const [transferPredatesRefund, setTransferPredatesRefund] = useState(false);
	const inputId = useId();
	const awaitingApproval = refund.transferStatus === "awaiting_approval";
	const money = formatMoney(refund.amount, refund.currency);

	const clearForm = (): void => {
		setReference("");
		setSourceOverride(false);
		setTransferPredatesRefund(false);
	};
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		subject: refund.id,
		dirty: reference !== "" || sourceOverride || transferPredatesRefund,
		values: reference,
		check: transferErrors,
		noErrors: {},
		resetRequests: attach.reset,
		seed: clearForm,
		clearForm,
	});
	const error = dialog.errors.reference;

	const openRefund = (): void => {
		void navigate({ to: "/refunds/$id", params: { id: refund.id } });
	};

	const submit = (): void => {
		if (awaitingApproval || dialog.pending) return;
		const errors = transferErrors(reference);
		dialog.setErrors(errors);
		if (errors.reference || !dialog.submitted()) return;
		attach.mutate(
			{
				reference: reference.trim(),
				sourceOverride,
				transferPredatesRefund,
			},
			{
				onSuccess: () => {
					toast.success({ title: "Transfer attached" });
					dialog.succeeded(step ? openRefund : undefined);
				},
				onError: () => dialog.failed(),
			},
		);
	};

	return (
		<Sheet {...dialog.sheet}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>
						{step ? "Attach transfer · Step 2 of 2" : "Attach transfer"}
					</SheetTitle>
					<SheetDescription>
						{awaitingApproval
							? `Wait for approval before sending ${money}.`
							: `Send ${money} to the destination, then enter the transaction reference. Senly checks the transfer on chain.`}
					</SheetDescription>
				</SheetHeader>
				<WriteForm submit={submit} explicit>
					<div className="customer-sheet__body">
						<div className="customer-sheet__section">
							<div className="refund-sheet__payer">
								<span className="domain-write__choice-label">Destination</span>
								<span className="refund-sheet__address" translate="no">
									{refund.destination ?? "—"}
								</span>
							</div>
							{awaitingApproval ? (
								<Alert variant="warning" role="status">
									<AlertTitle>
										{REFUND_TRANSFER_STATUS_LABELS.awaiting_approval}
									</AlertTitle>
									<AlertDescription>
										{refundApprovalText(refund)}
									</AlertDescription>
								</Alert>
							) : (
								<>
									<Field
										name="reference"
										invalid={error !== undefined}
										required
									>
										<FieldLabel htmlFor={inputId}>
											Transaction reference
										</FieldLabel>
										<FieldControl
											id={inputId}
											value={reference}
											placeholder="0x…"
											disabled={dialog.pending}
											autoComplete="off"
											spellCheck={false}
											translate="no"
											onChange={(event: ChangeEvent<HTMLInputElement>) => {
												dialog.dismissFailure();
												setSourceOverride(false);
												setTransferPredatesRefund(false);
												setReference(event.target.value);
											}}
										/>
										<FieldError match={error !== undefined}>{error}</FieldError>
									</Field>
									<label className="price-sheet__check">
										<Checkbox
											checked={sourceOverride}
											disabled={dialog.pending}
											onCheckedChange={(next: boolean) => {
												dialog.dismissFailure();
												setSourceOverride(next);
											}}
										/>
										Sent from a listed refund source, not the receiving account
									</label>
									<label className="price-sheet__check">
										<Checkbox
											checked={transferPredatesRefund}
											disabled={dialog.pending}
											onCheckedChange={(next: boolean) => {
												dialog.dismissFailure();
												setTransferPredatesRefund(next);
											}}
										/>
										Sent before this refund was created
									</label>
								</>
							)}
						</div>
						<SheetError error={attach.error} />
					</div>
					<SheetFooter>
						{awaitingApproval ? (
							<>
								{refund.approvalId === null ? null : (
									<RefundApprovalLink approvalId={refund.approvalId} />
								)}
								<Button
									size="sm"
									onClick={() => {
										onOpenChange(false);
										openRefund();
									}}
								>
									Open refund
								</Button>
							</>
						) : (
							<>
								<SheetClose render={<Button variant="outline" size="sm" />}>
									{step ? "Attach later" : "Cancel"}
								</SheetClose>
								<Button size="sm" pending={dialog.pending} type="submit">
									Attach transfer
								</Button>
							</>
						)}
					</SheetFooter>
				</WriteForm>
				<DiscardGuard {...dialog.discardGuard} />
			</SheetContent>
		</Sheet>
	);
};

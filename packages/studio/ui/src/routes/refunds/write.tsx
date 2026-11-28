import { Button } from "@senly/ui/button";
import {
	Field,
	FieldControl,
	FieldDescription,
	FieldError,
	FieldLabel,
} from "@senly/ui/field";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
	InputGroupText,
} from "@senly/ui/input-group";
import { RadioGroup, RadioGroupItem } from "@senly/ui/radio-group";
import {
	Sheet,
	SheetClose,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
} from "@senly/ui/sheet";
import { Textarea } from "@senly/ui/textarea";
import { toast } from "@senly/ui/toast";
import { useNavigate } from "@tanstack/react-router";
import { useId, useMemo, useRef, useState } from "react";
import type { ChangeEvent, ReactElement } from "react";

import { operatorActorSchema } from "../../../../src/lanes/domain/contract";
import type {
	RefundCreateInput,
	RefundMode,
	RefundSummary,
} from "../../../../src/lanes/domain/contract";
import { verdictErrors } from "../../components/field-errors";
import { SheetError } from "../../components/sheet-error";
import { useWriteDialog } from "../../components/use-write-dialog";
import { formatMoney } from "../../lib/domain-format";
import { useCreateRefund } from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { DiscardGuard } from "../customers/write";
import { toMinorUnits } from "../prices/price-form";

const isRefundMode = (value: unknown): value is RefundMode =>
	value === "provider" || value === "recorded";

export type RefundFormValues = {
	mode: RefundMode;
	amount: string;
	reference: string;
	providerReference: string;
	actor: string;
	description: string;
};

export type RefundFormErrors = {
	amount?: string;
	reference?: string;
	providerReference?: string;
	actor?: string;
};

const EMPTY_VALUES: RefundFormValues = {
	mode: "provider",
	amount: "",
	reference: "",
	providerReference: "",
	actor: "",
	description: "",
};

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

export const validateRefundForm = (
	values: RefundFormValues,
	paymentIntentId: string,
	existingRefunds: ReadonlyArray<
		Pick<RefundSummary, "reference" | "sendStatus" | "status">
	>,
):
	| { state: "invalid"; errors: RefundFormErrors }
	| { state: "ready"; input: RefundCreateInput } => {
	const errors: RefundFormErrors = {};
	const amountText = values.amount.trim();
	let amount: number | undefined;
	if (amountText !== "") {
		const minor = toMinorUnits(amountText);
		if (minor === null || minor <= 0) {
			errors.amount = "Enter an amount above 0 with at most two decimals";
		} else {
			amount = minor;
		}
	}
	const reference = values.reference.trim();
	if (
		reference !== "" &&
		hasUnknownOutcomeReference(existingRefunds, reference)
	) {
		errors.reference =
			"A refund with this reference has an unknown start outcome and cannot be started again.";
	}
	const providerReference = values.providerReference.trim();
	if (values.mode === "recorded" && providerReference === "") {
		errors.providerReference =
			"Enter the external provider reference for a recorded refund.";
	}
	const actor = operatorActorSchema.safeParse(values.actor);
	if (values.mode === "recorded" && !actor.success) {
		errors.actor =
			actor.error.issues[0]?.message ??
			"Enter the operator recording this refund.";
	}
	if (Object.keys(errors).length > 0) {
		return { state: "invalid", errors };
	}
	const description = values.description.trim();
	const input: RefundCreateInput = {
		paymentIntentId,
		mode: values.mode,
	};
	if (amount !== undefined) input.amount = amount;
	if (reference !== "") input.reference = reference;
	if (values.mode === "recorded") input.providerReference = providerReference;
	if (values.mode === "recorded" && actor.success) input.actor = actor.data;
	if (description !== "") input.description = description;
	return { state: "ready", input };
};

export const RefundCreateSheet = ({
	paymentIntentId,
	maxAmount,
	currency,
	existingRefunds,
	open,
	onOpenChange,
}: {
	paymentIntentId: string;
	maxAmount: number;
	currency: string;
	existingRefunds: ReadonlyArray<
		Pick<RefundSummary, "reference" | "sendStatus" | "status">
	>;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const navigate = useNavigate();
	const create = useCreateRefund(client, open ? "inline" : "toast");
	const [values, setValues] = useState<RefundFormValues>(EMPTY_VALUES);
	const dirty =
		values.amount !== "" ||
		values.reference !== "" ||
		values.providerReference !== "" ||
		values.actor !== "" ||
		values.description !== "";
	const check = useMemo(
		() => (next: RefundFormValues) =>
			verdictErrors(
				validateRefundForm(next, paymentIntentId, existingRefunds),
				{},
			),
		[paymentIntentId, existingRefunds],
	);
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty,
		values,
		check,
		noErrors: {},
		resetRequests: create.reset,
		clearForm: () => setValues(EMPTY_VALUES),
	});
	const { errors, setErrors, pending } = dialog;
	const body = useRef<HTMLDivElement>(null);
	const modeLabel = useId();
	const amountId = useId();
	const referenceId = useId();
	const providerReferenceId = useId();
	const actorId = useId();
	const descriptionId = useId();

	const update = (patch: Partial<RefundFormValues>): void => {
		dialog.dismissFailure();
		setValues((current) => ({ ...current, ...patch }));
		dialog.edited();
	};

	const submit = (): void => {
		if (pending) return;
		const verdict = validateRefundForm(
			values,
			paymentIntentId,
			existingRefunds,
		);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			return;
		}
		setErrors({});
		dialog.submitted();
		create.mutate(
			{ ...verdict.input, idempotencyKey: dialog.idempotencyKey },
			{
				onSuccess: (detail) => {
					toast.success({
						title:
							values.mode === "recorded" ? "Refund recorded" : "Refund created",
						description: formatMoney(
							detail.refund.amount,
							detail.refund.currency,
						),
					});
					dialog.succeeded(() => {
						void navigate({
							to: "/refunds/$id",
							params: { id: detail.refund.id },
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
					<SheetTitle>Create refund</SheetTitle>
					<SheetDescription>
						{`Refund up to ${formatMoney(maxAmount, currency)} through the provider or record an external refund.`}
					</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body" ref={body}>
					<div className="customer-sheet__section">
						<div className="domain-write__choice">
							<span id={modeLabel} className="domain-write__choice-label">
								Refund mode
							</span>
							<RadioGroup
								aria-labelledby={modeLabel}
								value={values.mode}
								disabled={pending}
								onValueChange={(next) => {
									if (isRefundMode(next)) update({ mode: next });
								}}
							>
								<label className="price-sheet__check">
									<RadioGroupItem value="provider" />
									Provider refund
								</label>
								<label className="price-sheet__check">
									<RadioGroupItem value="recorded" />
									Recorded external refund
								</label>
							</RadioGroup>
						</div>

						<Field name="amount" invalid={errors.amount !== undefined}>
							<FieldLabel htmlFor={amountId}>Amount (optional)</FieldLabel>
							<InputGroup>
								<FieldControl
									render={<InputGroupInput />}
									id={amountId}
									inputMode="decimal"
									value={values.amount}
									placeholder="Leave blank for full refund"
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
							<FieldError match={errors.amount !== undefined}>
								{errors.amount}
							</FieldError>
						</Field>

						<Field name="reference" invalid={errors.reference !== undefined}>
							<FieldLabel htmlFor={referenceId}>Reference</FieldLabel>
							<FieldControl
								id={referenceId}
								value={values.reference}
								placeholder="Optional unique refund reference"
								disabled={pending}
								autoComplete="off"
								spellCheck={false}
								onChange={(event: ChangeEvent<HTMLInputElement>) =>
									update({ reference: event.target.value })
								}
							/>
							<FieldDescription>
								Reusing a reference whose start outcome is unknown is refused.
							</FieldDescription>
							<FieldError match={errors.reference !== undefined}>
								{errors.reference}
							</FieldError>
						</Field>

						{values.mode === "recorded" ? (
							<>
								<Field
									name="providerReference"
									invalid={errors.providerReference !== undefined}
								>
									<FieldLabel htmlFor={providerReferenceId}>
										Provider reference
									</FieldLabel>
									<FieldControl
										id={providerReferenceId}
										value={values.providerReference}
										placeholder="External refund receipt or hash"
										disabled={pending}
										autoComplete="off"
										spellCheck={false}
										onChange={(event: ChangeEvent<HTMLInputElement>) =>
											update({ providerReference: event.target.value })
										}
									/>
									<FieldError match={errors.providerReference !== undefined}>
										{errors.providerReference}
									</FieldError>
								</Field>
								<Field name="actor" invalid={errors.actor !== undefined}>
									<FieldLabel htmlFor={actorId}>Operator</FieldLabel>
									<FieldControl
										id={actorId}
										value={values.actor}
										placeholder="ops-wanjiku"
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
							</>
						) : null}

						<Field name="description">
							<FieldLabel htmlFor={descriptionId}>Description</FieldLabel>
							<Textarea
								id={descriptionId}
								rows={3}
								value={values.description}
								disabled={pending}
								onChange={(event) =>
									update({ description: event.target.value })
								}
							/>
						</Field>
					</div>
					<SheetError error={create.error} />
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<Button size="sm" pending={pending} onClick={submit}>
						{values.mode === "recorded" ? "Record refund" : "Create refund"}
					</Button>
				</SheetFooter>
				<DiscardGuard {...dialog.discardGuard} />
			</SheetContent>
		</Sheet>
	);
};

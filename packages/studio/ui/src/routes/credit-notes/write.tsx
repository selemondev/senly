import {
	AlertDialog,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@senly/ui/react/alert-dialog";
import { Button } from "@senly/ui/react/button";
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
import { useId, useMemo, useState } from "react";
import type { ChangeEvent, ReactElement } from "react";

import { creditNoteReasonSchema } from "../../../../src/lanes/domain/contract";
import type {
	CreditNoteOutcome,
	CreditNoteReason,
	CreditNoteSummary,
	InvoiceFull,
	InvoiceLine,
} from "../../../../src/lanes/domain/contract";
import { verdictErrors } from "../../components/field-errors";
import { SheetError } from "../../components/sheet-error";
import { useWriteDialog } from "../../components/use-write-dialog";
import { WriteForm } from "../../components/write-form";
import { isStaleCreditNoteWrite } from "../../lib/domain-errors";
import { formatMoney } from "../../lib/domain-format";
import { amountExample } from "../../lib/money-input";
import { useCreateCreditNote, useVoidCreditNote } from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { DiscardGuard } from "../customers/write";
import { invoiceNumberLabel } from "../invoices/format";
import {
	creditableLines,
	creditLeft,
	creditNoteFormDirty,
	emptyCreditNoteForm,
	validateCreditNote,
} from "./form";
import type {
	CreditNoteFormValues,
	CreditNoteMode,
	CreditNoteVerdict,
} from "./form";
import {
	CREDIT_NOTE_OUTCOME_LABELS,
	CREDIT_NOTE_REASON_LABELS,
	creditNoteAmount,
	creditNoteOutcomesFor,
} from "./format";

const isMode = (value: unknown): value is CreditNoteMode =>
	value === "amount" || value === "lines";

export const CreditNoteSheet = ({
	invoice,
	lines,
	notes,
	open,
	onOpenChange,
}: {
	invoice: InvoiceFull;
	lines: readonly InvoiceLine[];
	notes: readonly CreditNoteSummary[];
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const create = useCreateCreditNote(client, open ? "inline" : "toast");
	const outcomes = creditNoteOutcomesFor(invoice.status);
	const firstOutcome: CreditNoteOutcome = outcomes[0] ?? "REDUCE_AMOUNT_DUE";
	const [draft, setValues] = useState<CreditNoteFormValues>(() =>
		emptyCreditNoteForm(firstOutcome),
	);
	const left = creditLeft(invoice, notes);
	const creditable = creditableLines(lines, notes);
	const firstCreditable = creditable.find((line) => line.remaining > 0);
	const values: CreditNoteFormValues =
		firstCreditable === undefined && draft.mode === "lines"
			? { ...draft, mode: "amount" }
			: draft;
	const totalErrorLine =
		creditable.find(
			(line) => line.remaining > 0 && values.lines[line.id]?.trim(),
		) ?? firstCreditable;
	const verdictFor = (next: CreditNoteFormValues): CreditNoteVerdict =>
		validateCreditNote(
			{
				...next,
				outcome: outcomes.includes(next.outcome) ? next.outcome : firstOutcome,
			},
			{ left, lines: creditable, currency: invoice.currency },
		);
	const checked = useMemo(
		() => ({
			values,
			left,
			creditable,
			outcomes,
			firstOutcome,
			currency: invoice.currency,
		}),
		[values, left, creditable, outcomes, firstOutcome, invoice.currency],
	);
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty: creditNoteFormDirty(values, firstOutcome),
		values: checked,
		check: (next) =>
			verdictErrors(
				validateCreditNote(
					{
						...next.values,
						outcome: next.outcomes.includes(next.values.outcome)
							? next.values.outcome
							: next.firstOutcome,
					},
					{ left: next.left, lines: next.creditable, currency: next.currency },
				),
				{},
			),
		noErrors: {},
		resetRequests: create.reset,
		seed: () => setValues(emptyCreditNoteForm(firstOutcome)),
		clearForm: () => setValues(emptyCreditNoteForm(firstOutcome)),
	});
	const { errors, setErrors, pending } = dialog;

	const outcomeLabel = useId();
	const modeLabel = useId();
	const amountId = useId();
	const memoId = useId();

	const outcome = outcomes.includes(values.outcome)
		? values.outcome
		: firstOutcome;
	const money = (minor: number): string => formatMoney(minor, invoice.currency);
	const label = invoiceNumberLabel(invoice);

	const update = (patch: Partial<CreditNoteFormValues>): void => {
		dialog.dismissFailure();
		setValues((current) => ({ ...current, ...patch }));
		dialog.edited();
	};

	const submit = (): void => {
		if (pending) return;
		const verdict = verdictFor(values);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			return;
		}
		setErrors({});
		if (!dialog.submitted()) return;
		create.mutate(
			{
				...verdict.input,
				invoiceId: invoice.id,
				idempotencyKey: dialog.idempotencyKey,
			},
			{
				onSuccess: ({ creditNote }) => {
					toast.success({
						title: "Credit note issued",
						description: `${creditNote.number} · ${creditNoteAmount(creditNote)}`,
					});
					dialog.succeeded();
				},
				onError: (error) =>
					dialog.failed({ freshKey: isStaleCreditNoteWrite(error) }),
			},
		);
	};

	const description =
		outcomes.length === 1
			? `${CREDIT_NOTE_OUTCOME_LABELS[firstOutcome]} on ${label}`
			: label;

	return (
		<Sheet {...dialog.sheet}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Issue credit note</SheetTitle>
					<SheetDescription>
						{`${description} · ${money(left)} left to credit`}
					</SheetDescription>
				</SheetHeader>
				<WriteForm submit={submit} explicit>
					<div className="customer-sheet__body">
						<div className="customer-sheet__section">
							{outcomes.length > 1 ? (
								<div className="domain-write__choice">
									<span
										id={outcomeLabel}
										className="domain-write__choice-label"
									>
										Settled as
									</span>
									<RadioGroup
										aria-labelledby={outcomeLabel}
										value={outcome}
										disabled={pending}
										onValueChange={(next) => {
											const picked = outcomes.find((entry) => entry === next);
											if (picked !== undefined) update({ outcome: picked });
										}}
									>
										{outcomes.map((entry) => (
											<label key={entry} className="price-sheet__check">
												<RadioGroupItem value={entry} />
												{CREDIT_NOTE_OUTCOME_LABELS[entry]}
											</label>
										))}
									</RadioGroup>
								</div>
							) : null}
							{firstCreditable ? (
								<div className="domain-write__choice">
									<span id={modeLabel} className="domain-write__choice-label">
										Credit
									</span>
									<RadioGroup
										aria-labelledby={modeLabel}
										value={values.mode}
										disabled={pending}
										onValueChange={(next) => {
											if (isMode(next)) {
												setErrors({});
												update({ mode: next });
											}
										}}
									>
										<label className="price-sheet__check">
											<RadioGroupItem value="amount" />
											Whole amount
										</label>
										<label className="price-sheet__check">
											<RadioGroupItem value="lines" />
											By line
										</label>
									</RadioGroup>
								</div>
							) : null}
							{values.mode === "amount" ? (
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
											value={values.amount}
											placeholder={amountExample(1500, invoice.currency)}
											disabled={pending}
											autoComplete="off"
											spellCheck={false}
											onChange={(event: ChangeEvent<HTMLInputElement>) =>
												update({ amount: event.target.value })
											}
										/>
										<InputGroupAddon>
											<InputGroupText>{invoice.currency}</InputGroupText>
										</InputGroupAddon>
									</InputGroup>
									<FieldError match={errors.amount !== undefined}>
										{errors.amount}
									</FieldError>
								</Field>
							) : (
								<>
									{creditable.map((line) => {
										const error =
											errors.lines?.[line.id] ??
											(line.id === totalErrorLine?.id
												? errors.linesTotal
												: undefined);
										return (
											<Field
												key={line.id}
												name={`line-${line.id}`}
												invalid={error !== undefined}
											>
												<FieldLabel>{line.description}</FieldLabel>
												<InputGroup>
													<FieldControl
														render={<InputGroupInput />}
														inputMode="decimal"
														value={
															line.remaining === 0
																? ""
																: (values.lines[line.id] ?? "")
														}
														placeholder={amountExample(0, invoice.currency)}
														disabled={pending || line.remaining === 0}
														autoComplete="off"
														spellCheck={false}
														onChange={(event: ChangeEvent<HTMLInputElement>) =>
															update({
																lines: {
																	...values.lines,
																	[line.id]: event.target.value,
																},
															})
														}
													/>
													<InputGroupAddon>
														<InputGroupText>{invoice.currency}</InputGroupText>
													</InputGroupAddon>
												</InputGroup>
												<FieldDescription>
													{line.remaining === 0
														? "Fully credited"
														: `Up to ${money(line.remaining)}`}
												</FieldDescription>
												<FieldError match={error !== undefined}>
													{error}
												</FieldError>
											</Field>
										);
									})}
								</>
							)}
							<Field name="reason">
								<FieldLabel>Reason</FieldLabel>
								<Select
									items={CREDIT_NOTE_REASON_LABELS}
									value={values.reason}
									disabled={pending}
									onValueChange={(next: CreditNoteReason | null) => {
										if (next !== null) update({ reason: next });
									}}
								>
									<SelectTrigger aria-label="Reason">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										{creditNoteReasonSchema.options.map((reason) => (
											<SelectItem key={reason} value={reason}>
												{CREDIT_NOTE_REASON_LABELS[reason]}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</Field>
							<Field name="memo" invalid={errors.memo !== undefined}>
								<FieldLabel htmlFor={memoId}>Memo</FieldLabel>
								<Textarea
									id={memoId}
									name="memo"
									rows={3}
									value={values.memo}
									disabled={pending}
									aria-describedby={
										errors.memo !== undefined ? `${memoId}-error` : undefined
									}
									aria-invalid={errors.memo !== undefined || undefined}
									onChange={(event) => update({ memo: event.target.value })}
								/>
								<FieldError
									id={`${memoId}-error`}
									match={errors.memo !== undefined}
								>
									{errors.memo}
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
							Issue credit note
						</Button>
					</SheetFooter>
				</WriteForm>
				<DiscardGuard {...dialog.discardGuard} />
			</SheetContent>
		</Sheet>
	);
};

export const CreditNoteVoidDialog = ({
	note,
	open,
	onOpenChange,
}: {
	note: Pick<
		CreditNoteSummary,
		"id" | "number" | "outcome" | "amount" | "currency"
	>;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const voidNote = useVoidCreditNote(client, note.id);

	const submit = (): void => {
		voidNote.mutate(undefined, {
			onSuccess: () => {
				toast.success({
					title: "Credit note voided",
					description: note.number,
				});
				onOpenChange(false);
			},
			onError: (error) => {
				if (isStaleCreditNoteWrite(error)) onOpenChange(false);
			},
		});
	};

	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent className="domain-write">
				<AlertDialogHeader>
					<AlertDialogTitle>{`Void ${note.number}?`}</AlertDialogTitle>
					<AlertDialogDescription>
						{note.outcome === "REDUCE_AMOUNT_DUE"
							? `The invoice's amount due goes back up by ${creditNoteAmount(note)}. This can't be undone.`
							: `The customer balance goes down by ${creditNoteAmount(note)}. This can't be undone.`}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</AlertDialogClose>
					<Button
						variant="destructive"
						size="sm"
						pending={voidNote.isPending}
						onClick={submit}
					>
						Void credit note
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};

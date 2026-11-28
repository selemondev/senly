import { Button } from "@senly/ui/button";
import {
	Field,
	FieldControl,
	FieldDescription,
	FieldError,
	FieldLabel,
} from "@senly/ui/field";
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
import { useId, useState } from "react";
import type { ChangeEvent, ReactElement } from "react";

import {
	operatorActorSchema,
	X402_KEEP_NOTE_MAX,
} from "../../../../src/lanes/domain/contract";
import type { X402PaymentSummary } from "../../../../src/lanes/domain/contract";
import { SheetError } from "../../components/sheet-error";
import { useWriteDialog } from "../../components/use-write-dialog";
import { formatMoney } from "../../lib/domain-format";
import { useKeepX402Payment } from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { DiscardGuard } from "../customers/write";

type KeepValues = { actor: string; note: string };
type KeepErrors = { actor?: string; note?: string };

const EMPTY: KeepValues = { actor: "", note: "" };

export const validateKeepForm = (values: KeepValues): KeepErrors => {
	const errors: KeepErrors = {};
	const actor = operatorActorSchema.safeParse(values.actor);
	if (!actor.success) {
		errors.actor =
			actor.error.issues[0]?.message ?? "Enter your operator name.";
	}
	const note = values.note.trim();
	if (note === "") errors.note = "Enter why the payment is kept";
	else if (note.length > X402_KEEP_NOTE_MAX) {
		errors.note = `Enter at most ${X402_KEEP_NOTE_MAX} characters`;
	}
	return errors;
};

export const X402KeepSheet = ({
	payment,
	open,
	onOpenChange,
}: {
	payment: X402PaymentSummary;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const keep = useKeepX402Payment(
		client,
		payment.id,
		open ? "inline" : "toast",
	);
	const [values, setValues] = useState<KeepValues>(EMPTY);
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty: values.actor !== "" || values.note !== "",
		values,
		check: validateKeepForm,
		noErrors: {},
		resetRequests: keep.reset,
		clearForm: () => setValues(EMPTY),
	});
	const { errors, setErrors, pending } = dialog;
	const actorId = useId();
	const noteId = useId();
	const money = formatMoney(payment.amount, payment.currency);

	const update = (patch: Partial<KeepValues>): void => {
		dialog.dismissFailure();
		setValues((current) => ({ ...current, ...patch }));
		dialog.edited();
	};

	const submit = (): void => {
		if (pending) return;
		const found = validateKeepForm(values);
		if (Object.keys(found).length > 0) {
			setErrors(found);
			return;
		}
		setErrors({});
		dialog.submitted();
		keep.mutate(
			{
				actor: values.actor.trim(),
				note: values.note.trim(),
				idempotencyKey: dialog.idempotencyKey,
			},
			{
				onSuccess: () => {
					toast.success({ title: "Payment kept", description: money });
					dialog.succeeded();
				},
				onError: () => dialog.failed(),
			},
		);
	};

	return (
		<Sheet {...dialog.sheet}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Keep payment</SheetTitle>
					<SheetDescription>
						Book {money} as revenue instead of refunding it. The agent paid, but
						the response never reached it. A kept payment can't be refunded
						later.
					</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body">
					<div className="customer-sheet__section">
						<Field name="actor" invalid={errors.actor !== undefined}>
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
							<FieldDescription>Saved in the audit log.</FieldDescription>
							<FieldError match={errors.actor !== undefined}>
								{errors.actor}
							</FieldError>
						</Field>
						<Field name="note" invalid={errors.note !== undefined}>
							<FieldLabel htmlFor={noteId}>Note</FieldLabel>
							<Textarea
								id={noteId}
								rows={4}
								value={values.note}
								disabled={pending}
								aria-invalid={errors.note !== undefined}
								onChange={(event) => update({ note: event.target.value })}
								onKeyDown={(event) => {
									if (event.key === "Enter" && (event.metaKey || event.ctrlKey))
										submit();
								}}
							/>
							<FieldDescription>
								Why the payment is kept, for example: the agent confirmed it
								received the quote.
							</FieldDescription>
							<FieldError match={errors.note !== undefined}>
								{errors.note}
							</FieldError>
						</Field>
					</div>
					<SheetError error={keep.error} />
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<Button size="sm" pending={pending} onClick={submit}>
						Keep payment
					</Button>
				</SheetFooter>
				<DiscardGuard {...dialog.discardGuard} />
			</SheetContent>
		</Sheet>
	);
};

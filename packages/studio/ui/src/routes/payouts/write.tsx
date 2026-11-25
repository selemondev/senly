import {
	AlertDialog,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@senly/ui/alert-dialog";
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
import {
	Sheet,
	SheetClose,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
} from "@senly/ui/sheet";
import { Switch } from "@senly/ui/switch";
import { Textarea } from "@senly/ui/textarea";
import { toast } from "@senly/ui/toast";
import { useId, useRef, useState } from "react";
import type { ChangeEvent, ReactElement } from "react";

import {
	CUSTOMER_BALANCE_CURRENCY,
	PAYOUT_DESCRIPTION_MAX,
	PAYOUT_DESCRIPTION_MIN,
} from "../../../../src/lanes/domain/contract";
import type { PayoutSummary } from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import { verdictErrors } from "../../components/field-errors";
import { SheetError } from "../../components/sheet-error";
import { useWriteDialog } from "../../components/use-write-dialog";
import { isStalePayoutWrite } from "../../lib/domain-errors";
import { shortId } from "../../lib/domain-format";
import {
	useCancelPayout,
	useCreatePayout,
	useProcessPayout,
} from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { DiscardGuard } from "../customers/write";
import { emptyPayoutForm, payoutFormDirty, validatePayout } from "./form";
import type { PayoutFormValues } from "./form";
import { payoutAmount } from "./format";

export const PayoutSheet = ({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const create = useCreatePayout(client, open ? "inline" : "toast");
	const [values, setValues] = useState<PayoutFormValues>(() =>
		emptyPayoutForm(),
	);
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty: payoutFormDirty(values),
		values,
		check: (next) => verdictErrors(validatePayout(next), {}),
		noErrors: {},
		resetRequests: create.reset,
		clearForm: () => setValues(emptyPayoutForm()),
	});
	const { errors, setErrors, pending } = dialog;
	const body = useRef<HTMLDivElement>(null);
	const amountId = useId();
	const descriptionId = useId();

	const update = (patch: Partial<PayoutFormValues>): void => {
		dialog.dismissFailure();
		setValues((current) => ({ ...current, ...patch }));
		dialog.edited();
	};

	const submit = (): void => {
		if (pending) return;
		const verdict = validatePayout(values);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			const invalid =
				verdict.errors.customer !== undefined
					? "customer"
					: verdict.errors.amount !== undefined
						? "amount"
						: "description";
			body.current?.querySelector<HTMLElement>(`[name="${invalid}"]`)?.focus();
			return;
		}
		setErrors({});
		dialog.submitted();
		create.mutate(
			{ ...verdict.input, idempotencyKey: dialog.idempotencyKey },
			{
				onSuccess: ({ payout }) => {
					toast.success({
						title: "Payout created",
						description: `${payoutAmount(payout)} to ${payout.customerName ?? shortId(payout.customerId)}`,
					});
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
					<SheetTitle>Create payout</SheetTitle>
					<SheetDescription>
						Pays a customer's phone number from the M-PESA B2C account. The
						payout stays pending until it is processed.
					</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body" ref={body}>
					<div className="customer-sheet__section">
						<Field name="customer" invalid={errors.customer !== undefined}>
							<FieldLabel>Customer</FieldLabel>
							<CustomerSelect
								name="customer"
								label="Customer"
								placeholder="Search by name, email or phone"
								value={values.customerId}
								invalid={errors.customer !== undefined}
								disabled={pending}
								onValueChange={(next) => update({ customerId: next })}
							/>
							<FieldError match={errors.customer !== undefined}>
								{errors.customer}
							</FieldError>
						</Field>
						<Field name="amount" invalid={errors.amount !== undefined}>
							<FieldLabel htmlFor={amountId}>Amount</FieldLabel>
							<InputGroup>
								<FieldControl
									render={<InputGroupInput />}
									id={amountId}
									inputMode="decimal"
									value={values.amount}
									placeholder="1,500"
									disabled={pending}
									autoComplete="off"
									spellCheck={false}
									onChange={(event: ChangeEvent<HTMLInputElement>) =>
										update({ amount: event.target.value })
									}
								/>
								<InputGroupAddon>
									<InputGroupText>{CUSTOMER_BALANCE_CURRENCY}</InputGroupText>
								</InputGroupAddon>
							</InputGroup>
							<FieldDescription>Whole shillings only.</FieldDescription>
							<FieldError match={errors.amount !== undefined}>
								{errors.amount}
							</FieldError>
						</Field>
						<label className="price-sheet__check">
							<Switch
								checked={values.fromBalance}
								disabled={pending}
								onCheckedChange={(fromBalance: boolean) =>
									update({ fromBalance })
								}
							/>
							Pay out the customer's balance
						</label>
						<Field
							name="description"
							invalid={errors.description !== undefined}
						>
							<FieldLabel htmlFor={descriptionId}>Description</FieldLabel>
							<Textarea
								id={descriptionId}
								name="description"
								rows={2}
								value={values.description}
								disabled={pending}
								aria-invalid={errors.description !== undefined || undefined}
								onChange={(event) =>
									update({ description: event.target.value })
								}
								onKeyDown={(event) => {
									if (
										event.key === "Enter" &&
										(event.metaKey || event.ctrlKey)
									) {
										submit();
									}
								}}
							/>
							<FieldDescription>
								Optional. {PAYOUT_DESCRIPTION_MIN} to {PAYOUT_DESCRIPTION_MAX}{" "}
								characters.
							</FieldDescription>
							<FieldError match={errors.description !== undefined}>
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
					<Button size="sm" pending={pending} onClick={submit}>
						Create payout
					</Button>
				</SheetFooter>
				<DiscardGuard {...dialog.discardGuard} />
			</SheetContent>
		</Sheet>
	);
};

type PayoutTarget = Pick<
	PayoutSummary,
	"id" | "amount" | "currency" | "phoneNumber" | "status"
> &
	Partial<Pick<PayoutSummary, "fromBalance">>;

export const PayoutProcessDialog = ({
	payout,
	open,
	onOpenChange,
}: {
	payout: PayoutTarget;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const processPayout = useProcessPayout(client, payout.id);
	const amount = payoutAmount(payout);

	const submit = (): void => {
		processPayout.mutate(undefined, {
			onSuccess: () => {
				toast.success({
					title: "Payout processing",
					description: `${amount} to ${payout.phoneNumber}`,
				});
				onOpenChange(false);
			},
			onError: (error) => {
				if (isStalePayoutWrite(error)) onOpenChange(false);
			},
		});
	};

	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent className="domain-write">
				<AlertDialogHeader>
					<AlertDialogTitle>{`Send ${amount} to ${payout.phoneNumber}?`}</AlertDialogTitle>
					<AlertDialogDescription>
						M-PESA pays this amount from the B2C account to the phone number. A
						processed payout can no longer be canceled.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogClose render={<Button variant="outline" size="sm" />}>
						Keep pending
					</AlertDialogClose>
					<Button size="sm" pending={processPayout.isPending} onClick={submit}>
						Process payout
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};

export const PayoutCancelDialog = ({
	payout,
	open,
	onOpenChange,
}: {
	payout: PayoutTarget;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const cancelPayout = useCancelPayout(client, payout.id);
	const amount = payoutAmount(payout);

	const submit = (): void => {
		cancelPayout.mutate(undefined, {
			onSuccess: () => {
				toast.success({
					title: "Payout canceled",
					description: `${amount} to ${payout.phoneNumber}`,
				});
				onOpenChange(false);
			},
			onError: (error) => {
				if (isStalePayoutWrite(error)) onOpenChange(false);
			},
		});
	};

	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent className="domain-write">
				<AlertDialogHeader>
					<AlertDialogTitle>{`Cancel the ${amount} payout?`}</AlertDialogTitle>
					<AlertDialogDescription>
						{payout.status === "FAILED"
							? "The payout failed and closes for good. Create a new payout to pay the customer."
							: payout.fromBalance === true
								? `${amount} is not sent to ${payout.phoneNumber} and returns to the customer's balance. Canceling is final.`
								: `${amount} is not sent to ${payout.phoneNumber}. Canceling is final.`}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogClose render={<Button variant="outline" size="sm" />}>
						Keep payout
					</AlertDialogClose>
					<Button
						variant="destructive"
						size="sm"
						pending={cancelPayout.isPending}
						onClick={submit}
					>
						Cancel payout
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};

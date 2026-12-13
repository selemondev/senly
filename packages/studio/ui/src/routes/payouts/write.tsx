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
import { Switch } from "@senly/ui/react/switch";
import { Textarea } from "@senly/ui/react/textarea";
import { toast } from "@senly/ui/react/toast";
import { useId, useMemo, useState } from "react";
import type { ChangeEvent, ReactElement } from "react";

import {
	PAYOUT_DESCRIPTION_MAX,
	PAYOUT_DESCRIPTION_MIN,
	publishedCurrencySchema,
} from "../../../../src/lanes/domain/contract";
import type { PayoutSummary } from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import { verdictErrors } from "../../components/field-errors";
import { SheetError } from "../../components/sheet-error";
import { useWriteDialog } from "../../components/use-write-dialog";
import { WriteForm } from "../../components/write-form";
import { isStalePayoutWrite } from "../../lib/domain-errors";
import { shortId } from "../../lib/domain-format";
import {
	useCancelPayout,
	useCreatePayout,
	usePayoutBalance,
	useProcessPayout,
	useProviderReport,
} from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { DiscardGuard } from "../customers/write";
import {
	CURRENCY_REQUIRED,
	emptyPayoutForm,
	payoutAccountNames,
	payoutFormDirty,
	validatePayout,
} from "./form";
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
	const report = useProviderReport(client);
	const balance = usePayoutBalance(client, false);
	const currencies = useMemo(() => {
		const seen = new Set<string>();
		for (const currency of report.data?.currencies ?? []) {
			seen.add(currency.toUpperCase());
		}
		for (const account of balance.data?.accounts ?? []) {
			seen.add(account.currency.toUpperCase());
		}
		return publishedCurrencySchema.options.filter((currency) =>
			seen.has(currency),
		);
	}, [report.data, balance.data]);
	const defaultCurrency = currencies[0] ?? "";
	const create = useCreatePayout(client, open ? "inline" : "toast");
	const [values, setValues] = useState<PayoutFormValues>(() =>
		emptyPayoutForm(defaultCurrency),
	);
	const activeCurrency =
		values.currency === "" ? defaultCurrency : values.currency;
	const currencyOptions =
		currencies.length > 0 &&
		(!activeCurrency || currencies.some((code) => code === activeCurrency))
			? currencies
			: publishedCurrencySchema.options;
	const accounts = payoutAccountNames(
		balance.data?.accounts ?? [],
		activeCurrency,
	);
	const activeAccount = accounts.includes(values.account) ? values.account : "";
	const effectiveValues = {
		...values,
		currency: activeCurrency,
		account: activeAccount,
	};
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty: payoutFormDirty(effectiveValues, defaultCurrency),
		values: effectiveValues,
		check: (next) => verdictErrors(validatePayout(next), {}),
		noErrors: {},
		resetRequests: create.reset,
		seed: () => setValues(emptyPayoutForm(defaultCurrency)),
		clearForm: () => setValues(emptyPayoutForm(defaultCurrency)),
	});
	const { errors, setErrors, pending } = dialog;

	const currencyId = useId();
	const accountId = useId();
	const amountId = useId();
	const descriptionId = useId();

	const update = (patch: Partial<PayoutFormValues>): void => {
		dialog.dismissFailure();
		setValues((current) => ({ ...current, ...patch }));
		dialog.edited();
	};

	const submit = (): void => {
		if (pending) return;
		const verdict = validatePayout(effectiveValues);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			return;
		}
		setErrors({});
		if (!dialog.submitted()) return;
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
						The payout stays pending until you process it. No funds move yet.
					</SheetDescription>
				</SheetHeader>
				<WriteForm submit={submit} explicit>
					<div className="customer-sheet__body">
						<div className="customer-sheet__section">
							<Field
								name="customer"
								invalid={errors.customer !== undefined}
								required
							>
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
							<Field
								name="currency"
								invalid={errors.currency !== undefined}
								required
							>
								<FieldLabel htmlFor={currencyId}>Currency</FieldLabel>
								<Select
									value={activeCurrency || null}
									disabled={pending}
									onValueChange={(next) => {
										if (next !== null) update({ currency: next, account: "" });
									}}
								>
									<SelectTrigger id={currencyId} aria-label="Currency">
										<SelectValue placeholder={CURRENCY_REQUIRED} />
									</SelectTrigger>
									<SelectContent>
										{currencyOptions.map((code) => (
											<SelectItem key={code} value={code}>
												{code}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
								<FieldError match={errors.currency !== undefined}>
									{errors.currency}
								</FieldError>
							</Field>
							{accounts.length > 0 ? (
								<Field name="account">
									<FieldLabel htmlFor={accountId}>
										Account label (metadata)
									</FieldLabel>
									<Select
										value={activeAccount || null}
										disabled={pending}
										onValueChange={(next) => {
											if (next !== null) update({ account: next });
										}}
									>
										<SelectTrigger id={accountId}>
											<SelectValue placeholder="None" />
										</SelectTrigger>
										<SelectContent>
											<SelectItem value="">None</SelectItem>
											{accounts.map((name) => (
												<SelectItem key={name} value={name}>
													{name}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								</Field>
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
										value={values.amount}
										placeholder="1,500"
										disabled={pending}
										autoComplete="off"
										spellCheck={false}
										onChange={(event: ChangeEvent<HTMLInputElement>) =>
											update({ amount: event.target.value })
										}
									/>
									{activeCurrency === "" ? null : (
										<InputGroupAddon>
											<InputGroupText>{activeCurrency}</InputGroupText>
										</InputGroupAddon>
									)}
								</InputGroup>
								{errors.amount === undefined ? (
									<FieldDescription>
										Enter the amount in major currency units.
									</FieldDescription>
								) : null}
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
									aria-describedby={
										errors.description !== undefined
											? `${descriptionId}-error`
											: undefined
									}
									aria-invalid={errors.description !== undefined || undefined}
									onChange={(event) =>
										update({ description: event.target.value })
									}
								/>
								<FieldDescription>
									Optional. {PAYOUT_DESCRIPTION_MIN} to {PAYOUT_DESCRIPTION_MAX}{" "}
									characters.
								</FieldDescription>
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
							Create payout
						</Button>
					</SheetFooter>
				</WriteForm>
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
						The provider sends this amount from the payout account. You can't
						cancel a processed payout.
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
					<AlertDialogTitle>{`Cancel ${amount} payout?`}</AlertDialogTitle>
					<AlertDialogDescription>
						{payout.status === "FAILED"
							? "This closes the failed payout permanently. Create a new payout to pay the customer."
							: payout.fromBalance === true
								? `${amount} is not sent to ${payout.phoneNumber} and returns to the customer's balance. This can't be undone.`
								: `${amount} is not sent to ${payout.phoneNumber}. This can't be undone.`}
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

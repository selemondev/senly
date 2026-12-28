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
import { useId, useState } from "react";
import type { ChangeEvent, ReactElement } from "react";

import {
	PAYOUT_DESCRIPTION_MAX,
	PAYOUT_DESCRIPTION_MIN,
} from "../../../../src/lanes/domain/contract";
import type {
	BalanceApp,
	PayoutSummary,
	PayoutTerms,
} from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import { verdictErrors } from "../../components/field-errors";
import { SheetError } from "../../components/sheet-error";
import { useWriteDialog } from "../../components/use-write-dialog";
import { WriteForm } from "../../components/write-form";
import { isStalePayoutWrite } from "../../lib/domain-errors";
import { formatMoney, shortId } from "../../lib/domain-format";
import { providerLabel } from "../../lib/domain-labels";
import {
	useCancelPayout,
	useCreatePayout,
	usePayoutBalance,
	useProcessPayout,
} from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { DiscardGuard } from "../customers/write";
import {
	emptyPayoutForm,
	payoutAccountNames,
	payoutFormDirty,
	validatePayout,
} from "./form";
import type { PayoutFormValues } from "./form";
import { payoutAmount } from "./format";

export const PayoutSheet = ({
	regular,
	testClock,
	providers,
	balances,
	open,
	onOpenChange,
}: {
	regular: PayoutTerms[];
	testClock: PayoutTerms[];
	providers: readonly { adapterId: string; name: string }[];
	balances: readonly BalanceApp[];
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const defaultCurrency = regular[0]?.currency ?? "";
	const create = useCreatePayout(client, open ? "inline" : "toast");
	const [values, setValues] = useState<PayoutFormValues>(() =>
		emptyPayoutForm(defaultCurrency),
	);
	const choices = values.testClock ? testClock : regular;
	const terms =
		choices.find((option) => option.currency === values.currency) ?? null;
	const providerName = terms
		? (providers.find((provider) => provider.adapterId === terms.provider)
				?.name ?? providerLabel(terms.provider))
		: null;
	const activeCurrency = values.currency;
	const accountProvider =
		open && !values.testClock && values.customerId !== null
			? (balances.find((balance) => balance.provider === terms?.provider) ??
				null)
			: null;
	const balance = usePayoutBalance(client, accountProvider, false);
	const accounts = payoutAccountNames(
		accountProvider && !balance.isError ? (balance.data?.accounts ?? []) : [],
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
		check: (next) => verdictErrors(validatePayout(next, terms), {}),
		noErrors: {},
		resetRequests: create.reset,
		seed: () => setValues(emptyPayoutForm(defaultCurrency)),
		clearForm: () => setValues(emptyPayoutForm(defaultCurrency)),
	});
	const { errors, setErrors, pending } = dialog;

	const accountId = useId();
	const currencyId = useId();
	const amountId = useId();
	const descriptionId = useId();

	const update = (patch: Partial<PayoutFormValues>): void => {
		dialog.dismissFailure();
		setValues((current) => ({ ...current, ...patch }));
		dialog.edited();
	};

	const submit = (): void => {
		if (pending) return;
		const verdict = validatePayout(effectiveValues, terms);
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
						Processing sends the payout. A balance payout reserves funds when
						created.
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
									onValueChange={(id, _label, customer) => {
										const onClock = !!customer?.testClock;
										const selected = onClock ? testClock : regular;
										const currency = selected[0]?.currency ?? "";
										update({
											customerId: id,
											expectedPhoneNumber: customer?.phoneNumber ?? null,
											testClock: onClock,
											currency,
											amount: activeCurrency === currency ? values.amount : "",
											account:
												activeCurrency === currency && !onClock
													? values.account
													: "",
										});
									}}
								/>
								<FieldDescription>
									{values.customerId === null
										? !regular.length
											? "Only test clock customers can receive payouts."
											: "Select a customer to review the recipient."
										: !terms
											? "No payout currency is available for this customer."
											: values.expectedPhoneNumber
												? `${values.testClock ? "Test clock · " : ""}${providerName} · ${values.expectedPhoneNumber}`
												: "This customer has no phone number."}
								</FieldDescription>
								<FieldError match={errors.customer !== undefined}>
									{errors.customer}
								</FieldError>
							</Field>
							{choices.length > 1 && values.customerId ? (
								<Field
									name="currency"
									required
									invalid={errors.currency !== undefined}
								>
									<FieldLabel htmlFor={currencyId}>Currency</FieldLabel>
									<Select
										value={terms?.currency ?? null}
										disabled={pending}
										onValueChange={(currency) => {
											if (currency && currency !== activeCurrency)
												update({ currency, account: "", amount: "" });
										}}
									>
										<SelectTrigger id={currencyId}>
											<SelectValue placeholder="Choose a currency" />
										</SelectTrigger>
										<SelectContent>
											{choices.map((choice) => (
												<SelectItem
													key={choice.currency}
													value={choice.currency}
												>
													{choice.currency}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
									<FieldError match={errors.currency !== undefined}>
										{errors.currency}
									</FieldError>
								</Field>
							) : null}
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
										disabled={pending || !terms}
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
										{terms
											? `From ${formatMoney(terms.min, terms.currency)} to ${formatMoney(terms.max, terms.currency)} in steps of ${formatMoney(terms.step, terms.currency)}.`
											: "Select a customer to see the payout currency."}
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
						<Button
							size="sm"
							pending={pending}
							disabled={
								!terms ||
								!values.expectedPhoneNumber ||
								terms.currency !== activeCurrency
							}
							type="submit"
						>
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

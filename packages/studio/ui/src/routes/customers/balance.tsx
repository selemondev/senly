import { Button } from "@senly/ui/react/button";
import { Card } from "@senly/ui/react/card";
import {
	Field,
	FieldControl,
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
import { Skeleton } from "@senly/ui/react/skeleton";
import { Textarea } from "@senly/ui/react/textarea";
import { toast } from "@senly/ui/react/toast";
import { Link } from "@tanstack/react-router";
import { Fragment, useId, useMemo, useState } from "react";
import type { ChangeEvent, ReactElement, ReactNode } from "react";

import {
	BALANCE_TRANSACTION_AMOUNT_MAX,
	BALANCE_TRANSACTION_DESCRIPTION_MAX,
	publishedCurrencySchema,
} from "../../../../src/lanes/domain/contract";
import type {
	CustomerBalanceTransaction,
	CustomerBalanceTransactionCreateInput,
} from "../../../../src/lanes/domain/contract";
import type { DomainColumn } from "../../components/domain-columns";
import { DomainPager } from "../../components/domain-pager";
import { verdictErrors } from "../../components/field-errors";
import { RelatedCard } from "../../components/related-cards";
import { SheetError } from "../../components/sheet-error";
import { TimeCell } from "../../components/time-cell";
import { useWriteDialog } from "../../components/use-write-dialog";
import { WriteForm } from "../../components/write-form";
import { cursorPager, firstPage, PAGE_SIZES } from "../../lib/cursor-pager";
import type { CursorSearch, PageSize } from "../../lib/cursor-pager";
import { DomainLaneError } from "../../lib/domain-client";
import type { DomainClient } from "../../lib/domain-client";
import { formatMoney, shortId } from "../../lib/domain-format";
import { BALANCE_TRANSACTION_TYPE_LABELS } from "../../lib/domain-labels";
import {
	useCreateCustomerBalanceTransaction,
	useCustomerBalanceTransactions,
	useProviderReport,
} from "../../lib/queries";
import { AMOUNT_TOO_LARGE, toMinorUnits } from "../prices/price-form";
import { useDomainClient } from "./client";
import { DomainErrorPanel } from "./errors";
import { DiscardGuard } from "./write";

export const BALANCE_HISTORY_ANCHOR = "balance-history";

const TITLE = "Balance";

const EMPTY = "No balance changes for this customer yet.";

const muted = <span className="domain-cell--muted">—</span>;

export type BalanceLine = { currency: string; amount: number };

export const balanceLines = (
	balances: Readonly<Record<string, number>>,
): BalanceLine[] =>
	Object.entries(balances)
		.map(([currency, amount]) => ({
			currency: currency.toUpperCase(),
			amount,
		}))
		.sort((a, b) => a.currency.localeCompare(b.currency));

export const CustomerBalanceLines = ({
	balances,
}: {
	balances: Readonly<Record<string, number>>;
}): ReactElement => {
	const lines = balanceLines(balances);
	if (lines.length === 0) {
		return (
			<span className="customer-balances" data-testid="customer-balances">
				No balance recorded
			</span>
		);
	}
	return (
		<span
			className="customer-balances"
			data-testid="customer-balances"
			style={{ display: "inline-flex", flexDirection: "column", gap: "0.2rem" }}
		>
			{lines.map((line) => (
				<span
					key={line.currency}
					className="customer-balances__line"
					data-testid={`customer-balance-line-${line.currency}`}
					data-currency={line.currency}
					translate="no"
				>
					{`${line.currency}: ${formatMoney(line.amount, line.currency)}`}
				</span>
			))}
		</span>
	);
};

const RecordLink = ({
	to,
	id,
	label,
}: {
	to:
		| "/credit-notes/$id"
		| "/invoices/$id"
		| "/receipts/$id"
		| "/subscriptions/$id"
		| "/payment-intents/$id";
	id: string;
	label: string;
}): ReactElement => (
	<Link to={to} params={{ id }} className="domain-row-link" title={id}>
		<span className="domain-row-link__id" translate="no">
			{label}
		</span>
	</Link>
);

const linkedRecord = (row: CustomerBalanceTransaction): ReactNode => {
	const links: ReactElement[] = [];
	if (row.creditNoteId !== null) {
		links.push(
			<RecordLink
				key="credit-note"
				to="/credit-notes/$id"
				id={row.creditNoteId}
				label={row.creditNoteNumber ?? shortId(row.creditNoteId)}
			/>,
		);
	}
	if (row.invoiceId !== null) {
		links.push(
			<RecordLink
				key="invoice"
				to="/invoices/$id"
				id={row.invoiceId}
				label={row.invoiceNumber ?? shortId(row.invoiceId)}
			/>,
		);
	}
	if (row.paymentReceiptId !== null) {
		links.push(
			<RecordLink
				key="receipt"
				to="/receipts/$id"
				id={row.paymentReceiptId}
				label={row.receiptNumber ?? shortId(row.paymentReceiptId)}
			/>,
		);
	}
	if (row.subscriptionId !== null) {
		links.push(
			<RecordLink
				key="subscription"
				to="/subscriptions/$id"
				id={row.subscriptionId}
				label={shortId(row.subscriptionId)}
			/>,
		);
	}
	if (row.paymentIntentId !== null) {
		links.push(
			<RecordLink
				key="payment-intent"
				to="/payment-intents/$id"
				id={row.paymentIntentId}
				label={
					row.refundId === null
						? shortId(row.paymentIntentId)
						: `Refund ${shortId(row.refundId)}`
				}
			/>,
		);
	}
	if (links.length === 0) return muted;
	return (
		<span>
			{links.map((link, index) => (
				<Fragment key={link.key}>
					{index === 0 ? null : ", "}
					{link}
				</Fragment>
			))}
		</span>
	);
};

const COLUMNS: ReadonlyArray<DomainColumn<CustomerBalanceTransaction>> = [
	{
		id: "type",
		header: "Type",
		kind: "text",
		priority: 1,
		title: (row) => row.id,
		cell: (row) => BALANCE_TRANSACTION_TYPE_LABELS[row.type],
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (row) =>
			row.amount < 0
				? `\u2212${formatMoney(-row.amount, row.currency)}`
				: `+${formatMoney(row.amount, row.currency)}`,
	},
	{
		id: "endingBalance",
		header: "Ending balance",
		kind: "money",
		priority: 2,
		cell: (row) => formatMoney(row.endingBalance, row.currency),
	},
	{
		id: "linked",
		header: "Linked to",
		kind: "text",
		priority: 2,
		cell: linkedRecord,
	},
	{
		id: "description",
		header: "Description",
		kind: "text",
		priority: 3,
		title: (row) => row.description ?? undefined,
		cell: (row) =>
			row.description === null ? (
				muted
			) : (
				<span className="domain-cell__clip">{row.description}</span>
			),
	},
	{
		id: "created",
		header: "Date",
		kind: "datetime",
		priority: 2,
		cell: (row) => <TimeCell iso={row.createdAt} />,
	},
];

export const BalanceHistoryCard = ({
	client,
	customerId,
	balances,
	enabled,
	actions,
}: {
	client: DomainClient;
	customerId: string;
	balances: Readonly<Record<string, number>>;
	enabled: boolean;
	actions: ReactNode;
}): ReactElement => {
	const [page, setPage] = useState<CursorSearch>(firstPage);
	const [limit, setLimit] = useState<PageSize>(PAGE_SIZES[0]);
	const history = useCustomerBalanceTransactions(
		client,
		customerId,
		{
			limit,
			startingAfter: page.starting_after,
			endingBefore: page.ending_before,
		},
		enabled,
	);

	if (history.data === undefined) {
		return (
			<Card
				id={BALANCE_HISTORY_ANCHOR}
				className="domain-card"
				aria-busy={history.error === null}
				data-pending={history.isLoading || undefined}
			>
				<div className="domain-related__head">
					<h2 className="domain-card__title">{TITLE}</h2>
					<div className="domain-related__actions">{actions}</div>
				</div>
				<p className="domain-related__summary">
					<CustomerBalanceLines balances={balances} />
				</p>
				{history.error === null ? (
					<div className="domain-skeleton-rows" aria-hidden="true">
						<Skeleton className="domain-line domain-line--row" />
						<Skeleton className="domain-line domain-line--row" />
					</div>
				) : (
					<DomainErrorPanel
						error={history.error}
						showBack={false}
						onRetry={() => void history.refetch()}
					/>
				)}
			</Card>
		);
	}

	return (
		<RelatedCard
			id={BALANCE_HISTORY_ANCHOR}
			title={TITLE}
			columns={COLUMNS}
			rows={history.data.data}
			empty={EMPTY}
			actions={actions}
			summary={<CustomerBalanceLines balances={balances} />}
			busy={history.isFetching}
			footer={
				<>
					{history.error === null ? null : (
						<DomainErrorPanel
							error={history.error}
							showBack={false}
							onRetry={() => void history.refetch()}
						/>
					)}
					<DomainPager
						pager={cursorPager(page, limit, history.data)}
						limit={limit}
						pending={history.isPending}
						onPage={setPage}
						onLimit={(next) => {
							setLimit(next);
							setPage(firstPage);
						}}
					/>
				</>
			}
		/>
	);
};

type Direction = "grant" | "debit";

const isDirection = (value: unknown): value is Direction =>
	value === "grant" || value === "debit";

type AdjustValues = {
	direction: Direction;
	currency: string;
	amount: string;
	description: string;
};

type AdjustErrors = {
	currency?: string;
	amount?: string;
	description?: string;
};

const emptyAdjustValues = (currency: string): AdjustValues => ({
	direction: "grant",
	currency,
	amount: "",
	description: "",
});

const CURRENCY_REQUIRED = "Choose a currency";
const AMOUNT_REQUIRED = "Enter an amount";
const AMOUNT_FORMAT =
	"Enter an amount with at most two decimals, like 1,500.50";
const AMOUNT_ZERO = "Enter an amount above 0";
const DESCRIPTION_TOO_LONG = `Use ${BALANCE_TRANSACTION_DESCRIPTION_MAX} characters or fewer`;

const validateAdjust = (
	values: AdjustValues,
	balances: Readonly<Record<string, number>>,
):
	| { state: "invalid"; errors: AdjustErrors }
	| {
			state: "ready";
			input: Omit<CustomerBalanceTransactionCreateInput, "idempotencyKey">;
	  } => {
	const errors: AdjustErrors = {};
	const currency = publishedCurrencySchema.safeParse(
		values.currency.trim().toUpperCase(),
	);
	if (!currency.success) errors.currency = CURRENCY_REQUIRED;
	const text = values.amount.trim();
	const minor = toMinorUnits(text);
	if (text === "") errors.amount = AMOUNT_REQUIRED;
	else if (text.startsWith("-") || minor === 0) errors.amount = AMOUNT_ZERO;
	else if (minor === null) errors.amount = AMOUNT_FORMAT;
	else if (minor > BALANCE_TRANSACTION_AMOUNT_MAX) {
		errors.amount = AMOUNT_TOO_LARGE;
	} else if (currency.success && values.direction === "debit") {
		const balance = balances[currency.data] ?? 0;
		if (minor > balance)
			errors.amount = `Debit at most ${formatMoney(balance, currency.data)}`;
	}
	const description = values.description.trim();
	if (description.length > BALANCE_TRANSACTION_DESCRIPTION_MAX) {
		errors.description = DESCRIPTION_TOO_LONG;
	}
	if (
		minor === null ||
		!currency.success ||
		errors.amount !== undefined ||
		errors.description !== undefined
	) {
		return { state: "invalid", errors };
	}
	const amount = values.direction === "grant" ? minor : -minor;
	return {
		state: "ready",
		input:
			description === ""
				? { amount, currency: currency.data }
				: { amount, currency: currency.data, description },
	};
};

export const BalanceAdjustSheet = ({
	customerId,
	customerName,
	balances,
	open,
	onOpenChange,
}: {
	customerId: string;
	customerName: string;
	balances: Readonly<Record<string, number>>;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const report = useProviderReport(client);
	const currencies = useMemo(() => {
		const set = new Set<string>();
		for (const currency of Object.keys(balances)) {
			set.add(currency.toUpperCase());
		}
		for (const currency of report.data?.currencies ?? []) {
			set.add(currency.toUpperCase());
		}
		return [...set]
			.filter((code) => publishedCurrencySchema.safeParse(code).success)
			.sort();
	}, [balances, report.data]);
	const defaultCurrency = currencies[0] ?? "";
	const create = useCreateCustomerBalanceTransaction(
		client,
		customerId,
		open ? "inline" : "toast",
	);
	const [values, setValues] = useState<AdjustValues>(() =>
		emptyAdjustValues(defaultCurrency),
	);
	const activeCurrency =
		values.currency === "" ? defaultCurrency : values.currency;
	const currencyOptions =
		currencies.length &&
		(!activeCurrency || currencies.includes(activeCurrency))
			? currencies
			: publishedCurrencySchema.options;
	const selectedBalance = balances[activeCurrency] ?? 0;
	const dirty =
		values.direction !== "grant" ||
		activeCurrency !== defaultCurrency ||
		values.amount.trim() !== "" ||
		values.description.trim() !== "";
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty,
		values: { ...values, currency: activeCurrency },
		check: (next) => verdictErrors(validateAdjust(next, balances), {}),
		noErrors: {},
		resetRequests: create.reset,
		seed: () => setValues(emptyAdjustValues(defaultCurrency)),
		clearForm: () => setValues(emptyAdjustValues(defaultCurrency)),
	});
	const { errors, setErrors, pending } = dialog;

	const directionLabel = useId();
	const currencyId = useId();
	const amountId = useId();
	const descriptionId = useId();

	const insufficient =
		create.error instanceof DomainLaneError &&
		create.error.code === "customer_balance_insufficient";
	const amountError =
		errors.amount ??
		(insufficient && activeCurrency !== ""
			? `Debit at most ${formatMoney(selectedBalance, activeCurrency)}`
			: undefined);

	const update = (patch: Partial<AdjustValues>): void => {
		dialog.dismissFailure();
		setValues((current) => ({ ...current, ...patch }));
		dialog.edited();
	};

	const submit = (): void => {
		if (pending) return;
		const verdict = validateAdjust(
			{ ...values, currency: activeCurrency },
			balances,
		);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			return;
		}
		setErrors({});
		if (!dialog.submitted()) return;
		create.mutate(
			{ ...verdict.input, idempotencyKey: dialog.idempotencyKey },
			{
				onSuccess: (transaction) => {
					toast.success({
						title:
							transaction.amount > 0 ? "Balance granted" : "Balance debited",
						description: `${customerName} · balance ${formatMoney(transaction.endingBalance, transaction.currency)}`,
					});
					dialog.succeeded();
				},
				onError: (error) =>
					dialog.failed({
						freshKey:
							error instanceof DomainLaneError &&
							error.code === "balance_write_reused",
					}),
			},
		);
	};

	return (
		<Sheet {...dialog.sheet}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Grant or debit</SheetTitle>
					<SheetDescription>
						{activeCurrency === ""
							? `Adjust a currency balance for ${customerName}.`
							: `${customerName}'s ${activeCurrency} balance is ${formatMoney(selectedBalance, activeCurrency)}.`}
					</SheetDescription>
				</SheetHeader>
				<WriteForm submit={submit} explicit>
					<div className="customer-sheet__body">
						<div className="customer-sheet__section">
							<div className="domain-write__choice">
								<span
									id={directionLabel}
									className="domain-write__choice-label"
								>
									Balance change
								</span>
								<RadioGroup
									aria-labelledby={directionLabel}
									value={values.direction}
									disabled={pending}
									onValueChange={(next) => {
										if (isDirection(next)) update({ direction: next });
									}}
								>
									<label className="price-sheet__check">
										<RadioGroupItem value="grant" />
										Grant
									</label>
									<label className="price-sheet__check">
										<RadioGroupItem value="debit" />
										Debit
									</label>
								</RadioGroup>
							</div>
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
										if (next !== null) update({ currency: next });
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
							<Field name="amount" invalid={amountError !== undefined} required>
								<FieldLabel htmlFor={amountId}>Amount</FieldLabel>
								<InputGroup>
									<FieldControl
										render={<InputGroupInput />}
										id={amountId}
										inputMode="decimal"
										value={values.amount}
										placeholder="1,500.00"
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
								<FieldError match={amountError !== undefined}>
									{amountError}
								</FieldError>
							</Field>
							<Field
								name="description"
								invalid={errors.description !== undefined}
							>
								<FieldLabel htmlFor={descriptionId}>Description</FieldLabel>
								<Textarea
									id={descriptionId}
									name="description"
									rows={3}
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
								<FieldError
									id={`${descriptionId}-error`}
									match={errors.description !== undefined}
								>
									{errors.description}
								</FieldError>
							</Field>
						</div>
						<SheetError error={insufficient ? null : create.error} />
					</div>
					<SheetFooter>
						<SheetClose render={<Button variant="outline" size="sm" />}>
							Cancel
						</SheetClose>
						<Button size="sm" pending={pending} type="submit">
							{values.direction === "grant" ? "Grant balance" : "Debit balance"}
						</Button>
					</SheetFooter>
				</WriteForm>
				<DiscardGuard {...dialog.discardGuard} />
			</SheetContent>
		</Sheet>
	);
};

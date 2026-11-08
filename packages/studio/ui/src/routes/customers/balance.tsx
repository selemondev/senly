import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { Field, FieldControl, FieldError, FieldLabel } from "@senly/ui/field";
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
import { Skeleton } from "@senly/ui/skeleton";
import { Textarea } from "@senly/ui/textarea";
import { toast } from "@senly/ui/toast";
import { Link } from "@tanstack/react-router";
import { Fragment, useCallback, useId, useRef, useState } from "react";
import type { ChangeEvent, ReactElement, ReactNode } from "react";

import {
	BALANCE_TRANSACTION_AMOUNT_MAX,
	BALANCE_TRANSACTION_DESCRIPTION_MAX,
	CUSTOMER_BALANCE_CURRENCY,
} from "../../../../src/lanes/domain/contract";
import type {
	CustomerBalanceTransaction,
	CustomerBalanceTransactionCreateInput,
} from "../../../../src/lanes/domain/contract";
import type { DomainColumn } from "../../components/domain-columns";
import { DomainPager } from "../../components/domain-pager";
import { RelatedCard } from "../../components/related-cards";
import { SheetError } from "../../components/sheet-error";
import { TimeCell } from "../../components/time-cell";
import { useResetOnOpen } from "../../components/use-reset-on-open";
import { cursorPager, firstPage, PAGE_SIZES } from "../../lib/cursor-pager";
import type { CursorSearch, PageSize } from "../../lib/cursor-pager";
import { DomainLaneError } from "../../lib/domain-client";
import type { DomainClient } from "../../lib/domain-client";
import { formatMoney, shortId } from "../../lib/domain-format";
import { BALANCE_TRANSACTION_TYPE_LABELS } from "../../lib/domain-labels";
import {
	useCreateCustomerBalanceTransaction,
	useCustomerBalanceTransactions,
} from "../../lib/queries";
import { AMOUNT_TOO_LARGE, toMinorUnits } from "../prices/price-form";
import { useDomainClient } from "./client";
import { DomainErrorPanel } from "./errors";
import { DiscardGuard } from "./write";

export const BALANCE_HISTORY_ANCHOR = "balance-history";

const TITLE = "Balance history";

const EMPTY = "No balance changes for this customer yet.";

const muted = <span className="domain-cell--muted">—</span>;

export const formatBalance = (minor: number): string =>
	formatMoney(minor, CUSTOMER_BALANCE_CURRENCY);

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
	enabled,
	actions,
}: {
	client: DomainClient;
	customerId: string;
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
			>
				<div className="domain-related__head">
					<h2 className="domain-card__title">{TITLE}</h2>
					<div className="domain-related__actions">{actions}</div>
				</div>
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
						noun="Balance transactions"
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
	amount: string;
	description: string;
};

type AdjustErrors = { amount?: string; description?: string };

const EMPTY_VALUES: AdjustValues = {
	direction: "grant",
	amount: "",
	description: "",
};

const AMOUNT_REQUIRED = "Enter an amount";
const AMOUNT_FORMAT =
	"Enter an amount with at most two decimals, like 1,500.50";
const AMOUNT_ZERO = "Enter an amount above 0";
const DESCRIPTION_TOO_LONG = `Use ${BALANCE_TRANSACTION_DESCRIPTION_MAX} characters or fewer`;

const validateAdjust = (
	values: AdjustValues,
):
	| { state: "invalid"; errors: AdjustErrors }
	| {
			state: "ready";
			input: Omit<CustomerBalanceTransactionCreateInput, "idempotencyKey">;
	  } => {
	const errors: AdjustErrors = {};
	const text = values.amount.trim();
	const minor = toMinorUnits(text);
	if (text === "") errors.amount = AMOUNT_REQUIRED;
	else if (minor === null) errors.amount = AMOUNT_FORMAT;
	else if (minor === 0) errors.amount = AMOUNT_ZERO;
	else if (minor > BALANCE_TRANSACTION_AMOUNT_MAX) {
		errors.amount = AMOUNT_TOO_LARGE;
	}
	const description = values.description.trim();
	if (description.length > BALANCE_TRANSACTION_DESCRIPTION_MAX) {
		errors.description = DESCRIPTION_TOO_LONG;
	}
	if (
		minor === null ||
		errors.amount !== undefined ||
		errors.description !== undefined
	) {
		return { state: "invalid", errors };
	}
	const amount = values.direction === "grant" ? minor : -minor;
	return {
		state: "ready",
		input: description === "" ? { amount } : { amount, description },
	};
};

export const BalanceAdjustSheet = ({
	customerId,
	customerName,
	balance,
	open,
	onOpenChange,
}: {
	customerId: string;
	customerName: string;
	balance: number;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const create = useCreateCustomerBalanceTransaction(
		client,
		customerId,
		open ? "inline" : "toast",
	);
	const [values, setValues] = useState<AdjustValues>(EMPTY_VALUES);
	const [errors, setErrors] = useState<AdjustErrors>({});
	const [discarding, setDiscarding] = useState(false);
	const body = useRef<HTMLDivElement>(null);
	const directionLabel = useId();
	const amountId = useId();
	const descriptionId = useId();
	const [idempotencyKey, setIdempotencyKey] = useState(() =>
		crypto.randomUUID(),
	);
	const { reset } = create;
	const restart = useCallback((): void => {
		setIdempotencyKey(crypto.randomUUID());
		reset();
	}, [reset]);
	useResetOnOpen(open, { isPending: create.isPending, reset: restart });

	const pending = create.isPending;
	const dirty = values.amount !== "" || values.description !== "";
	const insufficient =
		create.error instanceof DomainLaneError &&
		create.error.code === "customer_balance_insufficient";
	const amountError =
		errors.amount ??
		(insufficient ? `Debit at most ${formatBalance(balance)}` : undefined);

	const update = (patch: Partial<AdjustValues>): void => {
		if (create.error !== null) create.reset();
		setValues((current) => ({ ...current, ...patch }));
		setIdempotencyKey(crypto.randomUUID());
	};

	const submit = (): void => {
		if (pending) return;
		const verdict = validateAdjust(values);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			const invalid =
				verdict.errors.amount === undefined ? "description" : "amount";
			body.current?.querySelector<HTMLElement>(`[name="${invalid}"]`)?.focus();
			return;
		}
		setErrors({});
		create.mutate(
			{ ...verdict.input, idempotencyKey },
			{
				onSuccess: (transaction) => {
					toast.success({
						title:
							transaction.amount > 0 ? "Balance granted" : "Balance debited",
						description: `${customerName} · balance ${formatMoney(transaction.endingBalance, transaction.currency)}`,
					});
					setValues(EMPTY_VALUES);
					setIdempotencyKey(crypto.randomUUID());
					onOpenChange(false);
				},
				onError: (error) => {
					if (
						error instanceof DomainLaneError &&
						error.code === "balance_write_reused"
					) {
						setIdempotencyKey(crypto.randomUUID());
					}
				},
			},
		);
	};

	const discard = (): void => {
		setDiscarding(false);
		setValues(EMPTY_VALUES);
		setIdempotencyKey(crypto.randomUUID());
		setErrors({});
		onOpenChange(false);
	};

	const close = (next: boolean): void => {
		if (next || pending) {
			onOpenChange(next);
			return;
		}
		if (dirty) {
			setDiscarding(true);
			return;
		}
		setErrors({});
		onOpenChange(false);
	};

	return (
		<Sheet open={open} onOpenChange={close}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Grant or debit</SheetTitle>
					<SheetDescription>
						{`${customerName} has a balance of ${formatBalance(balance)}.`}
					</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body" ref={body}>
					<div className="customer-sheet__section">
						<div className="domain-write__choice">
							<span id={directionLabel} className="domain-write__choice-label">
								Balance change
							</span>
							<RadioGroup
								aria-labelledby={directionLabel}
								value={values.direction}
								disabled={pending}
								onValueChange={(next: unknown) => {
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
						<Field name="amount" invalid={amountError !== undefined}>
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
								<InputGroupAddon>
									<InputGroupText>{CUSTOMER_BALANCE_CURRENCY}</InputGroupText>
								</InputGroupAddon>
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
							<FieldError match={errors.description !== undefined}>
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
					<Button size="sm" pending={pending} onClick={submit}>
						{values.direction === "grant" ? "Grant balance" : "Debit balance"}
					</Button>
				</SheetFooter>
				<DiscardGuard
					open={discarding}
					onOpenChange={setDiscarding}
					onDiscard={discard}
				/>
			</SheetContent>
		</Sheet>
	);
};

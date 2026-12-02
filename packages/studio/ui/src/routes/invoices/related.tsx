import { Card } from "@senly/ui/react/card";
import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";

import type {
	InvoiceCollection,
	PaymentIntentSummary,
} from "../../../../src/lanes/domain/contract";
import type { RelatedRow } from "../../../../src/lanes/domain/related/contract";
import { IdCell, MoneyCell, TextCell } from "../../components/cells";
import { Field, FieldGrid } from "../../components/detail-fields";
import type { DomainColumn } from "../../components/domain-columns";
import { failureTitle } from "../../components/payment-error";
import { RelatedTable } from "../../components/related-cards";
import { withIdColumn, withSortKeys } from "../../components/related-columns";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import {
	PAYMENT_INTENT_STATUS_TONES,
	shortId,
	toneOf,
} from "../../lib/domain-format";
import { TRANSACTION_STATUS_LABELS } from "../../lib/domain-labels";
import {
	PAYMENT_INTENT_STATUS_LABELS,
	paymentIntentStatusLabel,
} from "../payment-intents/format";
import { ReceiptMatchBadge } from "../receipts/list";
import { attemptOf, formatZonedTime, INVOICE_STATUS_LABELS } from "./format";

export const INVOICE_FILTER_LABELS = { status: INVOICE_STATUS_LABELS };
export const PAYMENT_INTENT_FILTER_LABELS = {
	status: PAYMENT_INTENT_STATUS_LABELS,
};
export const TRANSACTION_FILTER_LABELS = { status: TRANSACTION_STATUS_LABELS };

export const ZonedTime = ({
	iso,
	zone,
}: {
	iso: string;
	zone: string;
}): ReactElement => (
	<time dateTime={iso} title={`${zone} · ${iso}`}>
		{formatZonedTime(iso, zone)}
	</time>
);

const nextPromptValue = (
	collection: InvoiceCollection,
): ReactElement | string | null => {
	if (collection.promptsStopped) return "Prompts stopped";
	if (collection.attemptCount >= collection.maxAttempts) {
		return "No prompts left";
	}
	return collection.nextPromptAt === null ? null : (
		<ZonedTime iso={collection.nextPromptAt} zone={collection.timeZone} />
	);
};

type ScheduleRow = {
	id: string;
	at: string;
	step: string;
	intent: PaymentIntentSummary | null;
};

const scheduleRows = (
	collection: InvoiceCollection,
	intents: ReadonlyArray<PaymentIntentSummary>,
): ScheduleRow[] => [
	...[...intents]
		.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
		.map((intent) => ({
			id: intent.id,
			at: intent.createdAt,
			step: "Payment prompt sent",
			intent,
		})),
	...collection.plannedPrompts.map((iso, index) => ({
		id: `planned-${iso}`,
		at: iso,
		step: `Attempt ${attemptOf(
			collection.attemptCount + index + 1,
			collection.maxAttempts,
		)}`,
		intent: null,
	})),
];

const scheduleColumns = (
	zone: string,
): ReadonlyArray<DomainColumn<ScheduleRow>> => [
	{
		id: "when",
		header: "When",
		kind: "datetime",
		priority: 1,
		cell: (row) => <ZonedTime iso={row.at} zone={zone} />,
	},
	{
		id: "step",
		header: "Step",
		kind: "text",
		priority: 1,
		cell: (row) => row.step,
	},
	{
		id: "result",
		header: "Result",
		kind: "status",
		priority: 1,
		cell: (row) =>
			row.intent === null ? (
				<span className="domain-cell--muted">Scheduled</span>
			) : (
				<Link
					to="/payment-intents/$id"
					params={{ id: row.intent.id }}
					className="domain-row-link"
					title={failureTitle(
						row.intent.failureCode,
						row.intent.failureMessage,
					)}
				>
					<StatusBadge
						tone={toneOf(PAYMENT_INTENT_STATUS_TONES, row.intent.status)}
					>
						{paymentIntentStatusLabel(row.intent.status)}
					</StatusBadge>
					{row.intent.failureCode === null ? null : (
						<span className="domain-row-link__id" translate="no">
							{` ${row.intent.failureCode}`}
						</span>
					)}
				</Link>
			),
	},
];

export const InvoiceCollectionCard = ({
	collection,
	intents,
}: {
	collection: InvoiceCollection;
	intents: ReadonlyArray<PaymentIntentSummary>;
}): ReactElement => {
	const rows = scheduleRows(collection, intents);
	return (
		<Card className="domain-card">
			<h2 className="domain-card__title">Collection</h2>
			<FieldGrid>
				<Field
					label="Attempts"
					value={attemptOf(collection.attemptCount, collection.maxAttempts)}
				/>
				<Field
					label="Next payment prompt"
					value={nextPromptValue(collection)}
				/>
				<Field
					label="Stops collecting on"
					hideWhenNull
					value={
						collection.endsUnpaidBy === null ? null : (
							<ZonedTime
								iso={collection.endsUnpaidBy}
								zone={collection.timeZone}
							/>
						)
					}
				/>
				<Field
					label="Error"
					mono
					hideWhenNull
					value={collection.lastFailureCode}
				/>
				<Field label="Time zone" mono value={collection.timeZone} />
			</FieldGrid>
			{rows.length === 0 ? (
				<p className="domain-related__empty">
					No payment prompts sent or scheduled yet.
				</p>
			) : (
				<RelatedTable
					label="Collection schedule"
					columns={scheduleColumns(collection.timeZone)}
					rows={rows}
				/>
			)}
		</Card>
	);
};

const RECEIPT_COLUMNS: ReadonlyArray<
	DomainColumn<RelatedRow<"invoices.receipts">>
> = [
	{
		id: "receipt",
		header: "Receipt",
		kind: "id",
		priority: 1,
		required: true,
		cell: (receipt) => (
			<Link
				to="/receipts/$id"
				params={{ id: receipt.id }}
				className="domain-row-link"
				title={receipt.id}
			>
				<span className="domain-row-link__id" translate="no">
					{receipt.receiptNumber === ""
						? shortId(receipt.id)
						: receipt.receiptNumber}
				</span>
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (receipt) => <ReceiptMatchBadge match={receipt.match} />,
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (receipt) => (
			<MoneyCell amount={receipt.amount} currency={receipt.currency} />
		),
	},
	{
		id: "phone",
		header: "Phone",
		kind: "id",
		priority: 3,
		hiddenByDefault: true,
		cell: (receipt) => <TextCell value={receipt.payerPhone} identifier />,
	},
	{
		id: "accountNumber",
		header: "Account number",
		kind: "id",
		priority: 3,
		hiddenByDefault: true,
		cell: (receipt) => (
			<IdCell value={receipt.accountReference} subject="account number" />
		),
	},
	{
		id: "received",
		header: "Received",
		kind: "datetime",
		priority: 2,
		cell: (receipt) => <TimeCell iso={receipt.receivedAt} />,
	},
];

export const RECEIPT_TABLE_COLUMNS = withIdColumn(
	withSortKeys(RECEIPT_COLUMNS, { amount: "amount", received: "created" }),
	(receipt) => receipt.id,
);

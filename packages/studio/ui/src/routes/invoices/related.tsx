import { Card } from "@senly/ui/card";
import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";

import type {
	InvoiceCollection,
	PaymentIntentSummary,
	ReceiptSummary,
} from "../../../../src/lanes/domain/contract";
import { Field, FieldGrid } from "../../components/detail-fields";
import type { DomainColumn } from "../../components/domain-columns";
import { failureTitle } from "../../components/payment-error";
import { RelatedCard, RelatedTable } from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import {
	formatMoney,
	PAYMENT_INTENT_STATUS_TONES,
	shortId,
	toneOf,
} from "../../lib/domain-format";
import { paymentIntentStatusLabel } from "../payment-intents/format";
import { ReceiptMatchBadge } from "../receipts/list";
import { attemptOf, formatZonedTime } from "./format";

const COUNT = new Intl.NumberFormat();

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
			step: "M-PESA prompt sent",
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
				<Field label="Next M-PESA prompt" value={nextPromptValue(collection)} />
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
					No M-PESA prompts sent or scheduled yet.
				</p>
			) : (
				<RelatedTable
					label="Collection schedule"
					columns={scheduleColumns(collection.timeZone)}
					rows={rows}
				/>
			)}
			{collection.plannedPrompts.length === 0 && collection.attemptCount > 0 ? (
				<p className="domain-related__cap">
					{`${COUNT.format(collection.attemptCount)} of ${COUNT.format(collection.maxAttempts)} attempts used; no further prompts are scheduled.`}
				</p>
			) : null}
		</Card>
	);
};

const RECEIPT_COLUMNS: ReadonlyArray<DomainColumn<ReceiptSummary>> = [
	{
		id: "receipt",
		header: "M-PESA receipt",
		kind: "id",
		priority: 1,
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
		id: "match",
		header: "Match",
		kind: "status",
		priority: 1,
		cell: (receipt) => <ReceiptMatchBadge match={receipt.match} />,
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (receipt) => formatMoney(receipt.amount, receipt.currency),
	},
	{
		id: "received",
		header: "Received",
		kind: "datetime",
		priority: 2,
		cell: (receipt) => <TimeCell iso={receipt.receivedAt} />,
	},
];

export const InvoiceReceiptsCard = ({
	receipts,
}: {
	receipts: ReadonlyArray<ReceiptSummary>;
}): ReactElement => (
	<RelatedCard
		title="Receipts"
		columns={RECEIPT_COLUMNS}
		rows={receipts}
		limit={10}
		empty="No M-PESA paybill receipts matched this invoice yet."
	/>
);

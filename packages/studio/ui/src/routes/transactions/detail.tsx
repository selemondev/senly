import { Badge } from "@senly/ui/badge";
import { Card } from "@senly/ui/card";
import { getRouteApi, Link } from "@tanstack/react-router";
import { useRef } from "react";
import type { ReactElement } from "react";

import type {
	LedgerEntry,
	TransactionStatus,
} from "../../../../src/lanes/domain/contract";
import { Field, FieldGrid, timeValue } from "../../components/detail-fields";
import {
	CreatedStamp,
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
	DetailStamp,
} from "../../components/detail-page";
import type { SkeletonCard } from "../../components/detail-page";
import type { DomainColumn } from "../../components/domain-columns";
import { JsonCard } from "../../components/json-card";
import { RelatedTable } from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { formatMoney, shortId, statusTone } from "../../lib/domain-format";
import {
	ledgerAccountLabel,
	ledgerSourceLabel,
	providerLabel,
	TRANSACTION_STATUS_LABELS,
	TRANSACTION_TYPE_LABELS,
} from "../../lib/domain-labels";
import { useTransaction } from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { objectRoute } from "../events/search";
import { transactionReceipt } from "../payment-intents/format";
import { signedAmount } from "./list";
import { groupLedgerEntries, initialTransactionsSearch } from "./search";

const route = getRouteApi("/transactions/$id");

const SECTION = "Transactions";

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 7 },
	{ kind: "table", title: "Ledger", rows: 2 },
	{ kind: "json", title: "Raw data" },
];

/** Ledger legs are posted only once the money moves, so the reason there are none depends on how far it got. */
const ledgerEmpty = (status: TransactionStatus): string => {
	if (status === "PENDING")
		return "Ledger entries post when the payment completes.";
	if (status === "FAILED" || status === "REVERSED")
		return "No ledger entries: this payment never completed.";
	return "No ledger entries recorded for this transaction.";
};

const LedgerSource = ({ leg }: { leg: LedgerEntry }): ReactElement => {
	const intent =
		leg.sourceType === "payment_intent"
			? objectRoute("payment_intent", leg.sourceId)
			: null;
	if (intent !== null) {
		return (
			<Link
				className="domain-row-link"
				to="/payment-intents/$id"
				params={{ id: intent.id }}
				title={intent.id}
			>
				Payment intent{" "}
				<span className="domain-row-link__id" translate="no">
					{shortId(intent.id)}
				</span>
			</Link>
		);
	}
	return (
		<>
			{ledgerSourceLabel(leg.sourceType)}{" "}
			<code translate="no" title={leg.sourceId}>
				{shortId(leg.sourceId)}
			</code>
		</>
	);
};

const LEDGER_COLUMNS: ReadonlyArray<DomainColumn<LedgerEntry>> = [
	{
		id: "account",
		header: "Account",
		kind: "text",
		priority: 1,
		title: (leg) => leg.account,
		cell: (leg) => ledgerAccountLabel(leg.account),
	},
	{
		id: "debit",
		header: "Debit",
		kind: "money",
		priority: 1,
		cell: (leg) =>
			leg.direction === "DEBIT" ? formatMoney(leg.amount, leg.currency) : null,
	},
	{
		id: "credit",
		header: "Credit",
		kind: "money",
		priority: 1,
		cell: (leg) =>
			leg.direction === "CREDIT" ? formatMoney(leg.amount, leg.currency) : null,
	},
	{
		id: "source",
		header: "Source",
		kind: "text",
		priority: 2,
		cell: (leg) => <LedgerSource leg={leg} />,
	},
];

export const TransactionDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const detail = useTransaction(client, id);
	const heading = useRef<HTMLHeadingElement>(null);
	const back = (
		<DetailBackLink to="/transactions" search={initialTransactionsSearch}>
			{SECTION}
		</DetailBackLink>
	);

	if (detail.error !== null) {
		return (
			<DetailError
				back={back}
				section={SECTION}
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}
	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const { transaction, ledger, paybillReceiptId } = detail.data;
	const groups = groupLedgerEntries(ledger);
	const amount = signedAmount(transaction);
	const receiptNumber = transactionReceipt(transaction.providerMetadata);
	const customerId = transaction.customerId;
	return (
		<DetailPage title={amount} section={SECTION}>
			<DetailHeader
				back={back}
				headingRef={heading}
				title={amount}
				kind="money"
				status={
					<StatusBadge tone={statusTone(transaction.status)}>
						{TRANSACTION_STATUS_LABELS[transaction.status]}
					</StatusBadge>
				}
				meta={[
					<DetailStamp key="type">
						{TRANSACTION_TYPE_LABELS[transaction.type]}
					</DetailStamp>,
					<CreatedStamp key="created" iso={transaction.createdAt} />,
				]}
				id={transaction.id}
				idLabel="Copy transaction id"
			/>

			<Card className="domain-card">
				<h2 className="domain-card__title">Details</h2>
				<FieldGrid>
					<Field
						label="Customer"
						mono={transaction.customerName === null}
						value={
							customerId === null ? null : (
								<Link
									className="domain-field__link"
									to="/customers/$id"
									params={{ id: customerId }}
									title={
										transaction.customerName === null
											? customerId
											: `${transaction.customerName} · ${customerId}`
									}
								>
									{transaction.customerName ?? shortId(customerId)}
								</Link>
							)
						}
					/>
					<Field
						label="Payment intent"
						mono
						value={
							<Link
								className="domain-field__link"
								to="/payment-intents/$id"
								params={{ id: transaction.paymentIntentId }}
								title={transaction.paymentIntentId}
							>
								{shortId(transaction.paymentIntentId)}
							</Link>
						}
					/>
					<Field label="Provider" value={providerLabel(transaction.provider)} />
					<Field
						label="Reference"
						value={transaction.providerReference}
						title={transaction.providerReference}
						mono
						truncate
					/>
					<Field
						label="Receipt"
						mono
						hideWhenNull
						value={
							paybillReceiptId === null ? (
								receiptNumber
							) : (
								<Link
									className="domain-field__link"
									to="/receipts/$id"
									params={{ id: paybillReceiptId }}
									title={paybillReceiptId}
								>
									{receiptNumber ?? shortId(paybillReceiptId)}
								</Link>
							)
						}
					/>
					<Field label="Description" value={transaction.description} />
					<Field label="Updated" value={timeValue(transaction.updatedAt)} />
				</FieldGrid>
			</Card>

			<Card className="domain-card">
				<h2 className="domain-card__title">
					Ledger
					<Badge variant="secondary">{ledger.length}</Badge>
				</h2>
				{groups.length === 0 ? (
					<p className="domain-related__empty">
						{ledgerEmpty(transaction.status)}
					</p>
				) : (
					groups.map((group) => (
						<div key={group.entryGroupId} className="domain-ledger-group">
							<div className="domain-ledger-group__head">
								<span
									className="domain-ledger-group__id"
									translate="no"
									title={group.entryGroupId}
								>
									Entry group …{group.entryGroupId.slice(-8)}
								</span>
								<StatusBadge tone={group.balanced ? "positive" : "negative"}>
									{group.balanced ? "Balanced" : "Unbalanced"}
								</StatusBadge>
							</div>
							<RelatedTable
								label="Ledger entries"
								columns={LEDGER_COLUMNS}
								rows={group.legs}
							/>
						</div>
					))
				)}
			</Card>

			<JsonCard
				title="Raw data"
				sections={[
					{ label: "Provider metadata", value: transaction.providerMetadata },
					{ label: "Metadata", value: transaction.metadata },
				]}
			/>
		</DetailPage>
	);
};

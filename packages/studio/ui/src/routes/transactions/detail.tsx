import { Badge } from "@senly/ui/badge";
import { Card } from "@senly/ui/card";
import { getRouteApi, Link } from "@tanstack/react-router";
import { useRef } from "react";
import type { ReactElement } from "react";

import type {
	LedgerEntry,
	TransactionStatus,
} from "../../../../src/lanes/domain/contract";
import { DetailActions } from "../../components/detail-actions";
import {
	KeyFacts,
	MetadataCard,
	RawDataCard,
	RecordLink,
} from "../../components/detail-layout";
import {
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
	DetailStamp,
} from "../../components/detail-page";
import type { SkeletonCard } from "../../components/detail-page";
import type { DomainColumn } from "../../components/domain-columns";
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import { RelatedTable } from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { DETAIL_LABELS } from "../../lib/detail-vocabulary";
import {
	formatMoney,
	shortId,
	TRANSACTION_STATUS_TONES,
} from "../../lib/domain-format";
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
import { ledgerTotals, refundSourceId } from "./ledger";
import { signedAmount } from "./list";
import { groupLedgerEntries, initialTransactionsSearch } from "./search";

const route = getRouteApi("/transactions/$id");

const SECTION = "Transactions";

const TABLE = "transactions";

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 8 },
	{ kind: "table", title: "Ledger entries", rows: 2 },
	{ kind: "json", title: "Raw data" },
];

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
	if (leg.sourceType.toLowerCase() === "refund") {
		const refund = refundSourceId([leg]);
		if (refund !== null) {
			return (
				<Link
					className="domain-row-link"
					to="/refunds/$id"
					params={{ id: refund }}
					title={refund}
				>
					Refund{" "}
					<span className="domain-row-link__id" translate="no">
						{shortId(refund)}
					</span>
				</Link>
			);
		}
	}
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
	useOpenInDatabaseAction({
		table: TABLE,
		id,
		enabled: detail.error === null && detail.data !== undefined,
	});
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
	const totals = ledgerTotals(ledger);
	const amount = signedAmount(transaction);
	const receiptNumber = transactionReceipt(transaction.providerMetadata);
	const customerId = transaction.customerId;
	const refundId = refundSourceId(ledger);
	const isRefund = transaction.type === "REFUND";
	const paymentIntentLink = (
		<RecordLink
			link={{
				to: "/payment-intents/$id",
				params: { id: transaction.paymentIntentId },
			}}
			id={transaction.paymentIntentId}
		/>
	);
	return (
		<DetailPage title={amount} section={SECTION}>
			<DetailHeader
				back={back}
				headingRef={heading}
				recordType="Transaction"
				title={amount}
				kind="money"
				status={
					<StatusBadge tone={TRANSACTION_STATUS_TONES[transaction.status]}>
						{TRANSACTION_STATUS_LABELS[transaction.status]}
					</StatusBadge>
				}
				statusReason={
					transaction.failureMessage === null
						? null
						: { text: transaction.failureMessage, tone: "negative" }
				}
				meta={[
					<DetailStamp key="type">
						{TRANSACTION_TYPE_LABELS[transaction.type]}
					</DetailStamp>,
				]}
				createdAt={transaction.createdAt}
				updatedAt={transaction.updatedAt}
				id={transaction.id}
				idSubject="transaction ID"
				actions={
					<DetailActions
						menuLabel="More transaction actions"
						menu={[openInDatabaseMenuItem({ table: TABLE, id })]}
					/>
				}
			/>

			<KeyFacts
				facts={[
					{
						label: "Source",
						value: isRefund ? (
							refundId === null ? null : (
								<RecordLink
									link={{ to: "/refunds/$id", params: { id: refundId } }}
									id={refundId}
									prefix="Refund"
								/>
							)
						) : (
							paymentIntentLink
						),
						hideWhenNull: !isRefund,
					},
					{
						label: "Payment intent",
						value: isRefund ? paymentIntentLink : null,
						hideWhenNull: true,
					},
					{
						label: "Customer",
						mono: transaction.customerName === null,
						value:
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
							),
					},
					{
						label: "Invoice",
						hideWhenNull: true,
						value:
							transaction.invoiceId === null ? null : (
								<RecordLink
									link={{
										to: "/invoices/$id",
										params: { id: transaction.invoiceId },
									}}
									id={transaction.invoiceId}
									label={transaction.invoiceNumber}
								/>
							),
					},
					{
						label: "Callback",
						hideWhenNull: true,
						value:
							transaction.callbackId === null ? null : (
								<RecordLink
									link={{
										to: "/callbacks/$id",
										params: { id: transaction.callbackId },
									}}
									id={transaction.callbackId}
								/>
							),
					},
					{ label: "Provider", value: providerLabel(transaction.provider) },
					{
						label: "Provider reference",
						value: transaction.providerReference,
						title: transaction.providerReference,
						mono: true,
						truncate: true,
					},
					{
						label: DETAIL_LABELS.mpesaReceipt,
						mono: true,
						hideWhenNull: true,
						value:
							paybillReceiptId === null ? (
								receiptNumber
							) : (
								<RecordLink
									link={{
										to: "/receipts/$id",
										params: { id: paybillReceiptId },
									}}
									id={paybillReceiptId}
									label={receiptNumber}
								/>
							),
					},
					{ label: "Description", value: transaction.description },
				]}
			/>

			<Card className="domain-card">
				<h2 className="domain-card__title">
					Ledger entries
					<Badge variant="secondary">{ledger.length}</Badge>
				</h2>
				{totals.length === 0 ? null : (
					<p className="domain-related__summary">
						{totals.map((total) => (
							<span key={total.currency} className="domain-ledger-check">
								<StatusBadge tone={total.balanced ? "positive" : "negative"}>
									{total.balanced
										? "Debits equal credits"
										: "Debits differ from credits"}
								</StatusBadge>
								<span className="domain-note">
									{`Debits ${formatMoney(total.debit, total.currency)} · Credits ${formatMoney(total.credit, total.currency)}`}
								</span>
							</span>
						))}
					</p>
				)}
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

			<MetadataCard metadata={transaction.metadata} />

			<RawDataCard
				table={TABLE}
				id={transaction.id}
				record={{ providerMetadata: transaction.providerMetadata }}
			/>
		</DetailPage>
	);
};

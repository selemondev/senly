import { Card } from "@senly/ui/react/card";
import { getRouteApi, Link } from "@tanstack/react-router";
import { useRef } from "react";
import type { ReactElement } from "react";

import type { LedgerEntry } from "../../../../src/lanes/domain/contract";
import { IdCell } from "../../components/cells";
import { DetailActions } from "../../components/detail-actions";
import { Field, FieldGrid } from "../../components/detail-fields";
import { RawDataCard, RecordLink } from "../../components/detail-layout";
import {
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
	DetailStamp,
} from "../../components/detail-page";
import type { SkeletonLayout } from "../../components/detail-page";
import type { DomainColumn } from "../../components/domain-columns";
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import { RelatedTable } from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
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
import { TRANSACTION_CHANNEL_LABELS } from "./channel";
import { refundSourceId } from "./ledger";
import { groupLedgerEntries, initialTransactionsSearch } from "./search";

const route = getRouteApi("/transactions/$id");

const SECTION = "Transactions";

const TABLE = "transactions";

const SKELETON: SkeletonLayout = {
	main: [
		{ kind: "fields", title: "Payment details", count: 4 },
		{ kind: "table", title: "Ledger entries", rows: 2 },
		{ kind: "json", title: "Raw data" },
	],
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
				notFound="unknown_transaction"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}
	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const { transaction, ledger } = detail.data;
	const groups = groupLedgerEntries(ledger);

	const amount = formatMoney(transaction.amount, transaction.currency);
	const receiptLabel =
		transaction.receiptNumber === transaction.providerReference
			? null
			: transaction.receiptNumber;

	return (
		<DetailPage
			title={amount}
			section={SECTION}
			header={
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
			}
			main={
				<>
					<Card className="domain-card">
						<h2 className="domain-card__title">Payment details</h2>
						<FieldGrid>
							<Field
								label="Provider"
								value={providerLabel(transaction.provider)}
							/>
							<Field
								label="Flow"
								hideWhenNull
								value={
									transaction.channel === null
										? null
										: TRANSACTION_CHANNEL_LABELS[transaction.channel]
								}
							/>
							<Field
								label="Payment intent"
								value={
									<RecordLink
										link={{
											to: "/payment-intents/$id",
											params: { id: transaction.paymentIntentId },
										}}
										id={transaction.paymentIntentId}
									/>
								}
							/>
							<Field
								label="Provider reference"
								value={
									<IdCell
										value={transaction.providerReference}
										subject="provider reference"
									/>
								}
							/>
							<Field
								label="Receipt"
								hideWhenNull
								value={
									transaction.receiptId ? (
										<RecordLink
											link={{
												to: "/receipts/$id",
												params: { id: transaction.receiptId },
											}}
											id={transaction.receiptId}
											label={receiptLabel}
										/>
									) : (
										receiptLabel
									)
								}
							/>
						</FieldGrid>
					</Card>
					<Card className="domain-card">
						<h2 className="domain-card__title">Ledger entries</h2>
						{groups.length === 0 ? (
							<p className="domain-related__empty">No ledger entries.</p>
						) : (
							groups.map((group) => (
								<div
									key={`${group.entryGroupId}:${group.currency}`}
									className="domain-ledger-group"
								>
									<div className="domain-ledger-group__head">
										<span
											className="domain-ledger-group__id"
											translate="no"
											title={group.entryGroupId}
										>
											Entry group …{group.entryGroupId.slice(-8)}
										</span>
										<StatusBadge
											tone={group.balanced ? "positive" : "negative"}
										>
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

					<RawDataCard
						table={TABLE}
						id={transaction.id}
						record={{ providerMetadata: transaction.providerMetadata }}
					/>
				</>
			}
		/>
	);
};

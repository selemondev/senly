import { Card } from "@senly/ui/card";
import { getRouteApi, Link } from "@tanstack/react-router";
import { useRef } from "react";
import type { ReactElement } from "react";

import { DetailActions } from "../../components/detail-actions";
import { Field, FieldGrid } from "../../components/detail-fields";
import {
	AttentionBanner,
	KeyFacts,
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
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import { DETAIL_LABELS } from "../../lib/detail-vocabulary";
import {
	formatDateTime,
	formatMoney,
	listTimeTitle,
	shortId,
} from "../../lib/domain-format";
import {
	receiptReviewReasonLabel,
	sentenceCase,
} from "../../lib/domain-labels";
import { useReceipt } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import { ReceiptCreditCard } from "./credit";
import { ReceiptMatchBadge } from "./list";
import { initialReceiptsSearch, RECEIPT_MATCH_REASON_LABELS } from "./search";

import "./receipts.css";

const route = getRouteApi("/receipts/$id");

const SECTION = "Receipts";

const TABLE = "payment_receipts";

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Payment receipt", count: 8 },
	{ kind: "fields", title: "Match", count: 2 },
	{ kind: "fields", title: "Payer", count: 3 },
	{ kind: "fields", title: "Matched to", count: 3 },
	{ kind: "json", title: "Raw data" },
];

const formatProviderTime = (raw: string): string => {
	const parts = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(raw);
	if (parts === null) return raw;
	const [, year, month, day, hour, minute, second] = parts;
	return `${year}-${month}-${day} ${hour}:${minute}:${second}`;
};

const formatBalance = (raw: string, currency: string): string => {
	const amount = Number(raw.replaceAll(",", "").trim());
	if (raw.trim() === "" || !Number.isFinite(amount)) return raw;
	try {
		return new Intl.NumberFormat("en-US", {
			style: "currency",
			currency: currency.toUpperCase(),
		}).format(amount);
	} catch {
		return raw;
	}
};

export const ReceiptDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const detail = useReceipt(client, id);
	const { handshake } = useConnection();
	const heading = useRef<HTMLHeadingElement>(null);
	useOpenInDatabaseAction({
		table: TABLE,
		id,
		enabled: detail.error === null && detail.data !== undefined,
	});

	const back = (
		<DetailBackLink to="/receipts" search={initialReceiptsSearch}>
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

	const { receipt, rawPayload } = detail.data;
	const amount = formatMoney(receipt.amount, receipt.currency);
	const { customerId, invoiceId, paymentIntentId, transactionId, callbackId } =
		receipt;
	const open = receipt.match === "unmatched" || receipt.match === "unverified";

	return (
		<DetailPage title={amount} section={SECTION}>
			<DetailHeader
				back={back}
				headingRef={heading}
				recordType="Payment receipt"
				title={amount}
				kind="money"
				status={<ReceiptMatchBadge match={receipt.match} />}
				meta={[
					<DetailStamp key="number">
						<span translate="no">{receipt.receiptNumber}</span>
					</DetailStamp>,
					receipt.networkName === null && receipt.network === null ? null : (
						<DetailStamp key="network">
							<span>{receipt.networkName ?? receipt.network}</span>
						</DetailStamp>
					),
				]}
				createdAt={receipt.createdAt}
				updatedAt={receipt.updatedAt}
				id={receipt.id}
				idSubject="receipt ID"
				actions={
					<DetailActions
						menuLabel="More receipt actions"
						menu={[openInDatabaseMenuItem({ table: TABLE, id: receipt.id })]}
					/>
				}
			/>

			{open ? (
				<AttentionBanner
					tone="warning"
					title={
						receipt.match === "unverified"
							? "Waiting for provider"
							: "No invoice matched this payment"
					}
				>
					{receipt.reviewReason !== null
						? receiptReviewReasonLabel(receipt.reviewReason)
						: receipt.matchReason === null
							? null
							: RECEIPT_MATCH_REASON_LABELS[receipt.matchReason]}
				</AttentionBanner>
			) : null}

			<KeyFacts
				title="Payment details"
				facts={[
					{
						label: DETAIL_LABELS.providerReceipt,
						value: receipt.receiptNumber,
						mono: true,
						hideWhenNull: true,
					},
					{
						label: "Status",
						value: sentenceCase(receipt.status),
					},
					{
						label: "Network",
						value: receipt.networkName ?? receipt.network,
						hideWhenNull: true,
					},
					{
						label: "Asset amount",
						value:
							receipt.assetAmount === null
								? null
								: receipt.assetId === null
									? receipt.assetAmount
									: `${receipt.assetAmount} ${receipt.assetId}`,
						mono: true,
						hideWhenNull: true,
					},
					{
						label: "Review reason",
						value:
							receipt.reviewReason === null
								? null
								: receiptReviewReasonLabel(receipt.reviewReason),
						hideWhenNull: true,
					},
					{
						label: "Account number",
						value: receipt.accountReference,
						title: receipt.accountReference,
						mono: true,
						truncate: true,
						hideWhenNull: true,
					},
					{
						label: "Payment line",
						value:
							receipt.paymentLine === null ? (
								receipt.paybill || null
							) : receipt.paymentLine.explorerUrl === null ? (
								receipt.paymentLine.text
							) : (
								<a
									className="domain-field__link"
									href={receipt.paymentLine.explorerUrl}
									target="_blank"
									rel="noreferrer"
								>
									{receipt.paymentLine.text}
								</a>
							),
						mono: true,
						hideWhenNull: true,
					},
					{
						label: "Received at",
						value: (
							<time
								dateTime={receipt.receivedAt}
								title={listTimeTitle(receipt.receivedAt)}
							>
								{formatDateTime(receipt.receivedAt)}
							</time>
						),
					},
					{
						label: "Provider time",
						value: formatProviderTime(receipt.providerTime),
						title: receipt.providerTime,
						mono: true,
						hideWhenNull: true,
					},
					{
						label: "Balance after",
						value:
							receipt.balanceAfter === null
								? null
								: formatBalance(receipt.balanceAfter, receipt.currency),
						title: receipt.balanceAfter ?? undefined,
						mono: true,
						hideWhenNull: true,
					},
					{
						label: "External reference",
						value: receipt.externalReference,
						title: receipt.externalReference ?? undefined,
						mono: true,
						truncate: true,
						hideWhenNull: true,
					},
					{
						label: "Receiver reference",
						value: receipt.receiverReference,
						title: receipt.receiverReference ?? undefined,
						mono: true,
						truncate: true,
						hideWhenNull: true,
					},
					{
						label: "Callback",
						hideWhenNull: true,
						value:
							callbackId === null ? null : (
								<RecordLink
									link={{ to: "/callbacks/$id", params: { id: callbackId } }}
									id={callbackId}
								/>
							),
					},
				]}
			/>

			<Card className="domain-card">
				<h2 className="domain-card__title">Match</h2>
				<FieldGrid>
					<Field
						label="Result"
						value={<ReceiptMatchBadge match={receipt.match} />}
					/>
					<Field
						label="Reason"
						value={
							receipt.matchReason === null
								? null
								: RECEIPT_MATCH_REASON_LABELS[receipt.matchReason]
						}
					/>
				</FieldGrid>
			</Card>

			<Card className="domain-card">
				<h2 className="domain-card__title">Payer</h2>
				<FieldGrid>
					<Field label={"Name"} value={receipt.payerName} />
					<Field
						label={
							receipt.payer === null || receipt.payer.type === "phone"
								? DETAIL_LABELS.phone
								: "Identifier"
						}
						mono
						value={
							receipt.payerPhoneMasked &&
							(receipt.payer === null || receipt.payer.type === "phone") ? (
								<>
									{receipt.payer?.display ?? receipt.payerPhone}
									<span className="domain-note">Masked</span>
								</>
							) : (
								(receipt.payer?.display ?? receipt.payerPhone)
							)
						}
					/>
					<Field
						label="Customer"
						mono={receipt.customerName === null}
						hideWhenNull
						value={
							customerId === null ? null : (
								<Link
									className="domain-field__link"
									to="/customers/$id"
									params={{ id: customerId }}
									title={
										receipt.customerName === null
											? customerId
											: `${receipt.customerName} · ${customerId}`
									}
								>
									{receipt.customerName ?? shortId(customerId)}
								</Link>
							)
						}
					/>
				</FieldGrid>
			</Card>

			{open ? (
				<ReceiptCreditCard
					key={receipt.id}
					receipt={receipt}
					readOnly={handshake.readOnly ? READ_ONLY_REASON : null}
				/>
			) : (
				<Card className="domain-card">
					<h2 className="domain-card__title">
						{receipt.match === "credited" ? "Credited to" : "Matched to"}
					</h2>
					<FieldGrid>
						<Field
							label="Invoice"
							hideWhenNull
							value={
								invoiceId === null ? null : (
									<RecordLink
										link={{ to: "/invoices/$id", params: { id: invoiceId } }}
										id={invoiceId}
										label={receipt.invoiceNumber}
									/>
								)
							}
						/>
						<Field
							label="Payment intent"
							hideWhenNull
							value={
								paymentIntentId === null ? null : (
									<RecordLink
										link={{
											to: "/payment-intents/$id",
											params: { id: paymentIntentId },
										}}
										id={paymentIntentId}
									/>
								)
							}
						/>
						<Field
							label="Transaction"
							hideWhenNull
							value={
								transactionId === null ? null : (
									<RecordLink
										link={{
											to: "/transactions/$id",
											params: { id: transactionId },
										}}
										id={transactionId}
									/>
								)
							}
						/>
					</FieldGrid>
				</Card>
			)}

			<RawDataCard table={TABLE} id={receipt.id} record={rawPayload} />
		</DetailPage>
	);
};

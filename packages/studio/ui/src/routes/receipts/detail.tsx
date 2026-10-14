import { Card } from "@senly/ui/card";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import { useMemo, useRef } from "react";
import type { ReactElement } from "react";

import { DetailActions } from "../../components/detail-actions";
import { Field, FieldGrid } from "../../components/detail-fields";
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
import { JsonCard } from "../../components/json-card";
import {
	formatDateTime,
	formatMoney,
	listTimeTitle,
	shortId,
} from "../../lib/domain-format";
import { useReceipt } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useDomainClient } from "../customers/client";
import { encodeFilter, initialTableSearch } from "../database/search";
import type { TableSearch } from "../database/search";
import { ReceiptMatchBadge } from "./list";
import { initialReceiptsSearch } from "./search";

import "./receipts.css";

const route = getRouteApi("/receipts/$id");

const SECTION = "Receipts";

const TABLE = "payment_receipts";

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Payment", count: 6 },
	{ kind: "fields", title: "Payer", count: 3 },
	{ kind: "fields", title: "Matched to", count: 3 },
	{ kind: "json", title: "Raw payload" },
];

/** The explorer filtered to this one row; receipt ids are already the bare row uuid. */
const databaseSearch = (id: string): TableSearch => ({
	...initialTableSearch("public"),
	filter: [encodeFilter({ column: "id", operator: "eq", value: id })],
});

/** `rawPayload` is `{ callback, payload }`; anything else still shows, whole, as the payload. */
const payloadSections = (
	raw: unknown,
): ReadonlyArray<{ label: string; value: unknown }> => {
	if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
		const record = raw as Record<string, unknown>;
		if ("callback" in record || "payload" in record) {
			return [
				{ label: "Callback", value: record.callback },
				{ label: "Payload", value: record.payload },
			];
		}
	}
	return [{ label: "Payload", value: raw }];
};

/** `TransTime` is `YYYYMMDDHHmmss` in Nairobi time, so it is spaced out, not converted. */
const formatProviderTime = (raw: string): string => {
	const parts = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(raw);
	if (parts === null) return raw;
	const [, year, month, day, hour, minute, second] = parts;
	return `${year}-${month}-${day} ${hour}:${minute}:${second}`;
};

/** `OrgAccountBalance` is a major-unit decimal string; anything unparsable shows as sent. */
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
	const navigate = useNavigate();
	const client = useDomainClient();
	const detail = useReceipt(client, id);
	const heading = useRef<HTMLHeadingElement>(null);
	const loaded = detail.error === null && detail.data !== undefined;
	const actions = useMemo<StudioAction[]>(
		() =>
			loaded
				? [
						{
							id: "receipt.database",
							label: "Open in database",
							group: "This page",
							keywords: ["table", "row", "payment_receipts"],
							run: () => {
								void navigate({
									to: "/database/$table",
									params: { table: TABLE },
									search: databaseSearch(id),
								});
							},
						},
					]
				: [],
		[loaded, navigate, id],
	);
	useRegisterActions(actions);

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
	const { customerId, invoiceId, paymentIntentId, transactionId } = receipt;

	return (
		<DetailPage title={amount} section={SECTION}>
			<DetailHeader
				back={back}
				headingRef={heading}
				title={amount}
				kind="money"
				status={<ReceiptMatchBadge match={receipt.match} />}
				meta={[
					<DetailStamp key="number">
						<span translate="no">{receipt.receiptNumber}</span>
					</DetailStamp>,
					<CreatedStamp key="created" iso={receipt.createdAt} />,
				]}
				id={receipt.id}
				idLabel="Copy receipt id"
				actions={
					<DetailActions
						menuLabel="More receipt actions"
						menu={[
							{
								id: "database",
								label: "Open in database",
								render: (
									<Link
										to="/database/$table"
										params={{ table: TABLE }}
										search={databaseSearch(receipt.id)}
									/>
								),
							},
						]}
					/>
				}
			/>

			<Card className="domain-card">
				<h2 className="domain-card__title">Payment</h2>
				<FieldGrid>
					<Field
						label="Receipt number"
						value={receipt.receiptNumber}
						mono
						hideWhenNull
					/>
					<Field
						label="Account number"
						value={receipt.accountReference}
						title={receipt.accountReference}
						mono
						truncate
						hideWhenNull
					/>
					<Field label="Paybill" value={receipt.paybill} mono hideWhenNull />
					<Field
						label="Received at"
						value={
							<time
								dateTime={receipt.receivedAt}
								title={listTimeTitle(receipt.receivedAt)}
							>
								{formatDateTime(receipt.receivedAt)}
							</time>
						}
					/>
					<Field
						label="M-Pesa time"
						value={formatProviderTime(receipt.providerTime)}
						title={receipt.providerTime}
						mono
						hideWhenNull
					/>
					<Field
						label="Balance after"
						value={
							receipt.balanceAfter === null
								? null
								: formatBalance(receipt.balanceAfter, receipt.currency)
						}
						title={receipt.balanceAfter ?? undefined}
						mono
						hideWhenNull
					/>
					<Field
						label="External reference"
						value={receipt.externalReference}
						title={receipt.externalReference ?? undefined}
						mono
						truncate
						hideWhenNull
					/>
					<Field
						label="Receiver reference"
						value={receipt.receiverReference}
						title={receipt.receiverReference ?? undefined}
						mono
						truncate
						hideWhenNull
					/>
					<Field
						label="Updated"
						value={
							<time
								dateTime={receipt.updatedAt}
								title={listTimeTitle(receipt.updatedAt)}
							>
								{formatDateTime(receipt.updatedAt)}
							</time>
						}
					/>
				</FieldGrid>
			</Card>

			<Card className="domain-card">
				<h2 className="domain-card__title">Payer</h2>
				<FieldGrid>
					<Field label="Name" value={receipt.payerName} />
					<Field
						label="Phone"
						mono
						value={
							receipt.payerPhoneMasked ? (
								<>
									{receipt.payerPhone}
									<span
										className="domain-note"
										title="M-Pesa hid part of this phone number"
									>
										Masked
									</span>
								</>
							) : (
								receipt.payerPhone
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

			<Card className="domain-card">
				<h2 className="domain-card__title">Matched to</h2>
				{receipt.match === "unmatched" ? (
					<p className="receipt-note">
						<TriangleAlert size={13} aria-hidden="true" />
						No invoice or payment intent claims this receipt.
					</p>
				) : null}
				<FieldGrid>
					<Field
						label="Invoice"
						mono
						value={
							invoiceId === null ? null : (
								<Link
									className="domain-field__link"
									to="/invoices/$id"
									params={{ id: invoiceId }}
									title={invoiceId}
								>
									{receipt.invoiceNumber ?? shortId(invoiceId)}
								</Link>
							)
						}
					/>
					<Field
						label="Payment intent"
						mono
						value={
							paymentIntentId === null ? null : (
								<Link
									className="domain-field__link"
									to="/payment-intents/$id"
									params={{ id: paymentIntentId }}
									title={paymentIntentId}
								>
									{shortId(paymentIntentId)}
								</Link>
							)
						}
					/>
					<Field
						label="Transaction"
						mono
						value={
							transactionId === null ? null : (
								<Link
									className="domain-field__link"
									to="/transactions/$id"
									params={{ id: transactionId }}
									title={transactionId}
								>
									{shortId(transactionId)}
								</Link>
							)
						}
					/>
				</FieldGrid>
			</Card>

			<JsonCard title="Raw payload" sections={payloadSections(rawPayload)} />
		</DetailPage>
	);
};

import { Card } from "@senly/ui/card";
import { useCopy } from "@senly/ui/copy-button";
import { getRouteApi } from "@tanstack/react-router";
import { useRef } from "react";
import type { ReactElement, ReactNode } from "react";

import { DetailActions } from "../../components/detail-actions";
import { Field, FieldGrid, timeValue } from "../../components/detail-fields";
import {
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
import { JsonCard } from "../../components/json-card";
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import { RelatedPagedTable } from "../../components/related-table";
import {
	callbackResultContext,
	darajaResultMeaning,
} from "../../lib/daraja-results";
import { jsonText } from "../../lib/detail-copy";
import { DETAIL_LABELS } from "../../lib/detail-vocabulary";
import {
	formatDuration,
	formatMoney,
	formatSize,
} from "../../lib/domain-format";
import { providerLabel } from "../../lib/domain-labels";
import { useProviderCallback } from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { callbackCurl } from "./curl";
import { callbackHandling } from "./handling";
import { CallbackOutcomeBadge } from "./list";
import {
	CALLBACK_FILTER_LABELS,
	SAME_REFERENCE_TABLE_COLUMNS,
} from "./related-columns";
import {
	CALLBACK_CORRELATION_LABELS,
	CALLBACK_KIND_LABELS,
	callbackResponseOf,
	initialCallbacksSearch,
} from "./search";

const route = getRouteApi("/callbacks/$id");

const SECTION = "Callbacks";

const TABLE = "provider_callbacks";

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Summary", count: 6 },
	{ kind: "fields", title: "M-PESA result", count: 6 },
	{ kind: "fields", title: "What Senly did", count: 5 },
	{ kind: "table", title: "Callbacks with the same reference", rows: 1 },
	{ kind: "json", title: "Request payload" },
	{ kind: "fields", title: "Request headers", count: 3 },
	{ kind: "json", title: "Response" },
];

const PayloadCard = ({
	title,
	value,
	emptyText,
	note,
}: {
	title: string;
	value: unknown;
	emptyText: string;
	note?: ReactNode;
}): ReactElement =>
	jsonText(value) === null ? (
		<Card className="domain-card">
			<h2 className="domain-card__title">{title}</h2>
			<p className="domain-related__empty">{emptyText}</p>
		</Card>
	) : (
		<JsonCard
			title={title}
			sections={[{ label: title, value }]}
			actions={
				note === undefined ? undefined : (
					<span className="domain-note">{note}</span>
				)
			}
		/>
	);

export const CallbackDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const detail = useProviderCallback(client, id);
	const copy = useCopy();
	const heading = useRef<HTMLHeadingElement>(null);
	useOpenInDatabaseAction({
		table: TABLE,
		id,
		enabled: detail.error === null && detail.data !== undefined,
	});

	const back = (
		<DetailBackLink to="/callbacks" search={initialCallbacksSearch}>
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

	const { callback, headers, body, responseBody } = detail.data;
	const title = `${CALLBACK_KIND_LABELS[callback.kind]} callback`;
	const { paymentIntentId, paymentReceiptId, refundId } = callback;
	const headerEntries = Object.entries(headers);
	const handling = callbackHandling(callback);
	const resultMeaning = darajaResultMeaning(
		callbackResultContext(callback.kind),
		callback.resultCode,
	);
	const response = callbackResponseOf(callback);
	const payoutId =
		callback.object?.type === "payout" ? callback.object.id : null;
	const linked = [
		paymentIntentId === null ? null : (
			<Field
				key="intent"
				label="Payment intent"
				value={
					<RecordLink
						link={{
							to: "/payment-intents/$id",
							params: { id: paymentIntentId },
						}}
						id={paymentIntentId}
					/>
				}
			/>
		),
		paymentReceiptId === null ? null : (
			<Field
				key="receipt"
				label="Receipt"
				value={
					<RecordLink
						link={{ to: "/receipts/$id", params: { id: paymentReceiptId } }}
						id={paymentReceiptId}
						label={callback.receiptNumber}
					/>
				}
			/>
		),
		payoutId === null ? null : (
			<Field
				key="payout"
				label="Payout"
				value={
					<RecordLink
						link={{ to: "/payouts/$id", params: { id: payoutId } }}
						id={payoutId}
					/>
				}
			/>
		),
		refundId === null ? null : (
			<Field
				key="refund"
				label="Refund"
				value={
					<RecordLink
						link={{ to: "/refunds/$id", params: { id: refundId } }}
						id={refundId}
					/>
				}
			/>
		),
	].filter((field) => field !== null);

	return (
		<DetailPage title={title} section={SECTION}>
			<DetailHeader
				back={back}
				headingRef={heading}
				recordType="Provider callback"
				title={title}
				status={
					<CallbackOutcomeBadge
						outcome={callback.outcome}
						code={callback.outcomeCode}
					/>
				}
				meta={[
					<DetailStamp key="route" title={callback.route}>
						<span translate="no">{callback.route}</span>
					</DetailStamp>,
				]}
				createdAt={callback.createdAt}
				updatedAt={callback.updatedAt}
				id={callback.id}
				idSubject="callback ID"
				actions={
					<DetailActions
						menuLabel="More callback actions"
						menu={[
							{
								id: "curl",
								label: "Copy as cURL",
								onSelect: () =>
									copy({
										text: callbackCurl({
											route: callback.route,
											headers,
											body,
										}),
										subject: "cURL command",
									}),
							},
							openInDatabaseMenuItem({ table: TABLE, id }),
						]}
					/>
				}
			/>

			<KeyFacts
				title="Summary"
				facts={[
					{ label: "Kind", value: CALLBACK_KIND_LABELS[callback.kind] },
					{ label: "Provider", value: providerLabel(callback.provider) },
					{ label: "Received", value: timeValue(callback.createdAt) },
					{
						label: "Route",
						value: callback.route,
						title: callback.route,
						mono: true,
						truncate: true,
					},
					{ label: "Source IP", value: callback.sourceIp, mono: true },
					{
						label: "Callback token",
						value: callback.tokenPresent ? "Present" : "Missing",
					},
				]}
			/>

			<KeyFacts
				title={DETAIL_LABELS.mpesaResult}
				facts={[
					{
						label: "Result code",
						hideWhenNull: true,
						value:
							callback.resultCode === null ? null : (
								<>
									<code translate="no">{callback.resultCode}</code>
									{resultMeaning === null ? null : (
										<span className="domain-note">{resultMeaning}</span>
									)}
								</>
							),
					},
					{
						label: "Result description",
						value: callback.resultDescription,
						hideWhenNull: true,
					},
					{
						label: CALLBACK_CORRELATION_LABELS[callback.kind],
						value: callback.providerReference,
						title: callback.providerReference ?? undefined,
						mono: true,
						truncate: true,
					},
					{
						label: DETAIL_LABELS.mpesaReceipt,
						value: callback.receiptNumber,
						mono: true,
						hideWhenNull: true,
					},
					{
						label: "Amount",
						value:
							callback.amount === null
								? null
								: formatMoney(callback.amount, callback.currency),
						hideWhenNull: true,
					},
					{
						label: DETAIL_LABELS.phone,
						value: callback.phone,
						mono: true,
						hideWhenNull: true,
					},
				]}
			/>

			<Card className="domain-card">
				<h2 className="domain-card__title">What Senly did</h2>
				<FieldGrid>
					<Field
						label={DETAIL_LABELS.handling}
						value={
							<CallbackOutcomeBadge
								outcome={callback.outcome}
								code={callback.outcomeCode}
							/>
						}
					/>
					<Field
						label="Handling code"
						value={callback.outcomeCode}
						title={callback.outcomeCode ?? undefined}
						mono
						truncate
						hideWhenNull
					/>
					<Field
						label="Answered Daraja"
						hideWhenNull
						value={
							response === null
								? null
								: `HTTP ${response.status}${response.verdict === null ? "" : ` · ${response.verdict}`}`
						}
					/>
					<Field
						label="Handled in"
						hideWhenNull
						value={
							callback.durationMs === null
								? null
								: formatDuration(callback.durationMs)
						}
					/>
					<Field
						label={DETAIL_LABELS.completed}
						value={timeValue(callback.processedAt)}
						hideWhenNull
					/>
					<Field label="Action taken" value={handling.headline} />
					<Field label="Reason" value={handling.reason} hideWhenNull />
					{linked.length > 0 ? (
						linked
					) : (
						<Field label="Records changed" value="None" />
					)}
				</FieldGrid>
			</Card>

			<RelatedPagedTable
				relation="callbacks.same-reference"
				parentId={callback.id}
				title="Callbacks with the same reference"
				noun="callbacks"
				columns={SAME_REFERENCE_TABLE_COLUMNS}
				filterLabels={CALLBACK_FILTER_LABELS}
				empty="No other callbacks."
			/>

			<PayloadCard
				title="Request payload"
				value={body}
				emptyText="No body stored."
				note={
					callback.bodyTruncated
						? `${formatSize(callback.bodyBytes)} · Truncated`
						: formatSize(callback.bodyBytes)
				}
			/>

			<Card className="domain-card">
				<h2 className="domain-card__title">Request headers</h2>
				{headerEntries.length === 0 ? (
					<p className="domain-related__empty">No headers stored.</p>
				) : (
					<FieldGrid>
						{headerEntries.map(([name, value]) => (
							<Field
								key={name}
								label={name}
								value={value}
								title={value}
								mono
								truncate
							/>
						))}
					</FieldGrid>
				)}
			</Card>

			<PayloadCard
				title="Response"
				value={responseBody}
				emptyText="No response stored."
			/>

			<RawDataCard table={TABLE} id={callback.id} record={callback} />
		</DetailPage>
	);
};

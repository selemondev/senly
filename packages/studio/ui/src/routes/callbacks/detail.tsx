import { Card } from "@senly/ui/card";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { useMemo, useRef } from "react";
import type { ReactElement } from "react";

import { DetailActions } from "../../components/detail-actions";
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
import { JsonCard } from "../../components/json-card";
import { jsonText, physicalId } from "../../lib/detail-copy";
import {
	formatDuration,
	formatMoney,
	formatSize,
	shortId,
} from "../../lib/domain-format";
import { providerLabel } from "../../lib/domain-labels";
import { useProviderCallback } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useDomainClient } from "../customers/client";
import { encodeFilter, initialTableSearch } from "../database/search";
import type { TableSearch } from "../database/search";
import { CallbackOutcomeBadge } from "./list";
import { CALLBACK_KIND_LABELS, initialCallbacksSearch } from "./search";

const route = getRouteApi("/callbacks/$id");

const SECTION = "Callbacks";

const TABLE = "provider_callbacks";

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Summary", count: 14 },
	{ kind: "fields", title: "Linked to", count: 3 },
	{ kind: "json", title: "Body" },
	{ kind: "fields", title: "Headers", count: 3 },
	{ kind: "json", title: "Response" },
];

const databaseSearch = (id: string): TableSearch => ({
	...initialTableSearch("public"),
	filter: [encodeFilter({ column: "id", operator: "eq", value: id })],
});

const PayloadCard = ({
	title,
	value,
	emptyText,
}: {
	title: string;
	value: unknown;
	emptyText: string;
}): ReactElement =>
	jsonText(value) === null ? (
		<Card className="domain-card">
			<h2 className="domain-card__title">{title}</h2>
			<p className="domain-related__empty">{emptyText}</p>
		</Card>
	) : (
		<JsonCard title={title} sections={[{ label: title, value }]} />
	);

export const CallbackDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const navigate = useNavigate();
	const client = useDomainClient();
	const detail = useProviderCallback(client, id);
	const heading = useRef<HTMLHeadingElement>(null);
	const loaded = detail.error === null && detail.data !== undefined;
	const actions = useMemo<StudioAction[]>(
		() =>
			loaded
				? [
						{
							id: "callback.database",
							label: "Open in database",
							group: "This page",
							keywords: ["table", "row", TABLE],
							run: () => {
								void navigate({
									to: "/database/$table",
									params: { table: TABLE },
									search: databaseSearch(physicalId(id)),
								});
							},
						},
					]
				: [],
		[loaded, navigate, id],
	);
	useRegisterActions(actions);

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

	return (
		<DetailPage title={title} section={SECTION}>
			<DetailHeader
				back={back}
				headingRef={heading}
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
					<CreatedStamp key="created" iso={callback.createdAt} />,
				]}
				id={callback.id}
				idSubject="callback ID"
				actions={
					<DetailActions
						menuLabel="More callback actions"
						menu={[
							{
								id: "database",
								label: "Open in database",
								render: (
									<Link
										to="/database/$table"
										params={{ table: TABLE }}
										search={databaseSearch(physicalId(callback.id))}
									/>
								),
							},
						]}
					/>
				}
			/>

			<Card className="domain-card">
				<h2 className="domain-card__title">Summary</h2>
				<FieldGrid>
					<Field label="Kind" value={CALLBACK_KIND_LABELS[callback.kind]} />
					<Field
						label="Outcome"
						value={
							<CallbackOutcomeBadge
								outcome={callback.outcome}
								code={callback.outcomeCode}
							/>
						}
					/>
					<Field
						label="Outcome code"
						value={callback.outcomeCode}
						title={callback.outcomeCode ?? undefined}
						mono
						truncate
						hideWhenNull
					/>
					<Field
						label="Route"
						value={callback.route}
						title={callback.route}
						mono
						truncate
					/>
					<Field label="Source IP" value={callback.sourceIp} mono />
					<Field
						label="HTTP status"
						value={
							callback.httpStatus === null ? null : String(callback.httpStatus)
						}
						mono
					/>
					<Field label="Result code" value={callback.resultCode} mono />
					<Field
						label="Reference"
						value={callback.providerReference}
						title={callback.providerReference ?? undefined}
						mono
						truncate
					/>
					<Field label="Receipt number" value={callback.receiptNumber} mono />
					<Field
						label="Amount"
						value={
							callback.amount === null
								? null
								: formatMoney(callback.amount, callback.currency)
						}
					/>
					<Field label="Received" value={timeValue(callback.createdAt)} />
					<Field label="Provider" value={providerLabel(callback.provider)} />
					<Field label="Processed" value={timeValue(callback.processedAt)} />
					<Field
						label="Duration"
						value={
							callback.durationMs === null
								? null
								: formatDuration(callback.durationMs)
						}
					/>
					<Field
						label="Token present"
						value={callback.tokenPresent ? "Yes" : "No"}
					/>
					<Field
						label="Body size"
						value={
							callback.bodyTruncated ? (
								<>
									{formatSize(callback.bodyBytes)}
									<span className="domain-note">Truncated</span>
								</>
							) : (
								formatSize(callback.bodyBytes)
							)
						}
					/>
				</FieldGrid>
			</Card>

			<Card className="domain-card">
				<h2 className="domain-card__title">Linked to</h2>
				<FieldGrid>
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
						label="Receipt"
						mono
						value={
							paymentReceiptId === null ? null : (
								<Link
									className="domain-field__link"
									to="/receipts/$id"
									params={{ id: paymentReceiptId }}
									title={paymentReceiptId}
								>
									{callback.receiptNumber ?? shortId(paymentReceiptId)}
								</Link>
							)
						}
					/>
					<Field
						label="Refund"
						mono
						value={refundId === null ? null : shortId(refundId)}
						title={refundId ?? undefined}
					/>
				</FieldGrid>
			</Card>

			<PayloadCard title="Body" value={body} emptyText="No body stored." />

			<Card className="domain-card">
				<h2 className="domain-card__title">Headers</h2>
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
		</DetailPage>
	);
};

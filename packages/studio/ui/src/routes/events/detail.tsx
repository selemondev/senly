import { Card } from "@senly/ui/card";
import { getRouteApi, Link } from "@tanstack/react-router";
import { useRef } from "react";
import type { ReactElement, ReactNode } from "react";

import type {
	DeliverySummary,
	EventFull,
	EventSkippedEndpoint,
} from "../../../../src/lanes/domain/contract";
import {
	deliveryColumns,
	DeliveryStatusBadge,
} from "../../components/delivery-columns";
import { DetailActions } from "../../components/detail-actions";
import {
	ActivityCard,
	AttentionBanner,
	KeyFacts,
	RawDataCard,
	RelatedRecords,
} from "../../components/detail-layout";
import {
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
} from "../../components/detail-page";
import type { SkeletonCard } from "../../components/detail-page";
import type { DomainColumn } from "../../components/domain-columns";
import { JsonCard } from "../../components/json-card";
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import { StreamTimeCell } from "../../components/time-cell";
import {
	deliveryActivityRow,
	eventActivityRow,
} from "../../lib/detail-activity";
import type { ActivityRow } from "../../lib/detail-activity";
import { DETAIL_LABELS } from "../../lib/detail-vocabulary";
import {
	DELIVERY_STATUS_TONES,
	formatDate,
	toneOf,
} from "../../lib/domain-format";
import { deliveryStatusLabel } from "../../lib/domain-labels";
import { useEvent, useEventList } from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { ResendDeliveryButton } from "../webhooks/delivery-actions";
import { hostOf } from "../webhooks/search";
import { deliveryAttemptsSummary } from "./format";
import { initialEventsSearch, objectRoute } from "./search";

const route = getRouteApi("/events/$id");

const TABLE = "events";

const DELIVERY_COLUMNS: ReadonlyArray<DomainColumn<DeliverySummary>> = [
	...deliveryColumns("event"),
	{
		id: "actions",
		header: "Actions",
		kind: "status",
		priority: 1,
		hideHeader: true,
		required: true,
		cell: (delivery) => <ResendDeliveryButton delivery={delivery} />,
	},
];

const SKIPPED_REASONS: Record<EventSkippedEndpoint["reason"], string> = {
	not_subscribed: "Not subscribed to this event type",
	disabled: "Endpoint is disabled",
	created_after: "Endpoint was created after this event",
};

const SKIPPED_COLUMNS: ReadonlyArray<DomainColumn<EventSkippedEndpoint>> = [
	{
		id: "endpoint",
		header: "Endpoint",
		kind: "text",
		priority: 1,
		title: (endpoint) => endpoint.url,
		cell: (endpoint) => (
			<Link
				to="/webhooks/$id"
				params={{ id: endpoint.id }}
				className="domain-row-link"
			>
				<span className="domain-cell__clip domain-cell__clip--medium">
					{endpoint.description ?? hostOf(endpoint.url)}
				</span>
			</Link>
		),
	},
	{
		id: "reason",
		header: "Why no delivery",
		kind: "text",
		priority: 1,
		cell: (endpoint) => SKIPPED_REASONS[endpoint.reason],
	},
];

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 6 },
	{ kind: "table", title: "Deliveries", rows: 2 },
	{ kind: "table", title: "Activity", rows: 3 },
	{ kind: "json", title: "Payload" },
];

const objectValue = (
	objectType: string | null,
	objectId: string | null,
): ReactNode => {
	if (objectId === null) return null;
	const ref = objectRoute(objectType, objectId);
	const id =
		ref === null ? (
			<span className="domain-field__value--mono" translate="no">
				{objectId}
			</span>
		) : (
			<Link
				to={ref.to}
				params={{ id: ref.id }}
				className="domain-field__link domain-field__value--mono"
				translate="no"
			>
				{ref.id}
			</Link>
		);
	return objectType === null ? (
		id
	) : (
		<>
			{objectType} {id}
		</>
	);
};

const causedByValue = (causedBy: EventFull["causedBy"]): ReactNode => {
	if (causedBy.kind === "test_clock") return "Test clock advance";
	if (causedBy.kind === "system") return "Senly background work";
	const request = [causedBy.method, causedBy.route]
		.filter((part) => part !== null)
		.join(" ");
	return request === "" ? "API request" : `API request ${request}`;
};

const AdjacentEvents = ({ event }: { event: EventFull }): ReactElement => {
	const client = useDomainClient();
	const list = useEventList(client, {
		limit: 100,
		objectType: event.objectType ?? undefined,
		objectId: event.objectId ?? undefined,
	});
	const rows = list.data?.data ?? [];
	const index = rows.findIndex((row) => row.id === event.id);
	const newer = index > 0 ? rows[index - 1] : undefined;
	const older = index === -1 ? undefined : rows[index + 1];
	if (newer === undefined && older === undefined) {
		return <span className="domain-cell--muted">—</span>;
	}
	return (
		<span className="domain-chip-group">
			{older === undefined ? null : (
				<Link
					to="/events/$id"
					params={{ id: older.id }}
					className="domain-field__link"
					title={older.id}
				>
					Previous: {older.type}
				</Link>
			)}
			{newer === undefined ? null : (
				<Link
					to="/events/$id"
					params={{ id: newer.id }}
					className="domain-field__link"
					title={newer.id}
				>
					Next: {newer.type}
				</Link>
			)}
		</span>
	);
};

const failureReason = (deliveries: ReadonlyArray<DeliverySummary>): string => {
	const failed = deliveries.find((row) => row.status === "FAILED");
	if (failed === undefined) return "The latest delivery attempt failed.";
	const endpoint = hostOf(failed.url);
	return failed.statusCode === null
		? `${endpoint} did not answer after ${failed.attempts} ${failed.attempts === 1 ? "attempt" : "attempts"}.`
		: `${endpoint} answered ${failed.statusCode} after ${failed.attempts} ${failed.attempts === 1 ? "attempt" : "attempts"}.`;
};

export const EventDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const detail = useEvent(client, id);
	const heading = useRef<HTMLHeadingElement>(null);
	useOpenInDatabaseAction({
		table: TABLE,
		id,
		enabled: detail.error === null && detail.data !== undefined,
	});
	const back = (
		<DetailBackLink to="/events" search={initialEventsSearch}>
			Events
		</DetailBackLink>
	);

	if (detail.error !== null) {
		return (
			<DetailError
				back={back}
				section="Events"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}
	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const { event, deliveries, skippedEndpoints } = detail.data;
	const failedDelivery = deliveries.find((row) => row.status === "FAILED");
	const attempts = deliveryAttemptsSummary(event);
	const activity: ActivityRow[] = [
		{ ...eventActivityRow(event, "event"), title: `${event.type} created` },
		...deliveries.map((delivery) =>
			deliveryActivityRow(delivery, {
				label: deliveryStatusLabel(delivery.status),
				tone: toneOf(DELIVERY_STATUS_TONES, delivery.status),
			}),
		),
	];
	return (
		<DetailPage title={event.type} section="Events">
			<DetailHeader
				back={back}
				headingRef={heading}
				recordType="Event"
				title={event.type}
				status={
					event.lastDeliveryStatus === null ? null : (
						<DeliveryStatusBadge status={event.lastDeliveryStatus} />
					)
				}
				statusReason={
					attempts === null
						? { text: "No endpoint received this event." }
						: {
								text: attempts,
								tone: event.failedDeliveries > 0 ? "negative" : "neutral",
							}
				}
				createdAt={event.createdAt}
				id={event.id}
				idSubject="event ID"
				actions={
					<DetailActions
						menuLabel="More event actions"
						menu={[openInDatabaseMenuItem({ table: TABLE, id: event.id })]}
					/>
				}
			/>
			{failedDelivery === undefined ||
			event.lastDeliveryStatus !== "FAILED" ? null : (
				<AttentionBanner
					title="The last delivery failed"
					action={
						<Link
							to="/webhook-deliveries/$id"
							params={{ id: failedDelivery.id }}
							className="domain-field__link"
						>
							Open the failed delivery
						</Link>
					}
				>
					{failureReason(deliveries)} Resend it from the Deliveries list once
					the endpoint is reachable.
				</AttentionBanner>
			)}
			<KeyFacts
				facts={[
					{
						label: "Object",
						span: "full",
						value: objectValue(event.objectType, event.objectId),
					},
					{
						label: "Caused by",
						value: causedByValue(event.causedBy),
					},
					{
						label: "Request ID",
						value: event.requestId,
						mono: true,
						title: "Identifier of the API request that created this event",
					},
					{ label: "API version", value: event.apiVersion, mono: true },
					{
						label: "Idempotency key",
						value: event.idempotencyKey,
						mono: true,
					},
					{
						label: "Last delivered",
						value:
							event.lastDeliveredAt === null ? null : (
								<StreamTimeCell iso={event.lastDeliveredAt} />
							),
					},
					...(event.objectType === null || event.objectId === null
						? []
						: [
								{
									label: "Same object",
									span: "full" as const,
									value: <AdjacentEvents event={event} />,
								},
							]),
				]}
			/>
			<RelatedRecords
				title="Deliveries"
				columns={DELIVERY_COLUMNS}
				rows={deliveries}
				limit={25}
				summary={attempts ?? undefined}
				empty="No deliveries yet. An endpoint subscribed to this event type receives one delivery here."
			/>
			<RelatedRecords
				title="Endpoints without a delivery"
				columns={SKIPPED_COLUMNS}
				rows={skippedEndpoints}
				limit={25}
				empty="Every enabled endpoint subscribed to this event type received a delivery."
			/>
			<ActivityCard rows={activity} record="event" />
			{event.redactedAt === null ? (
				<JsonCard
					title={DETAIL_LABELS.payload}
					sections={[{ label: DETAIL_LABELS.payload, value: event.data }]}
				/>
			) : (
				<Card className="domain-card">
					<h2 className="domain-card__title">{DETAIL_LABELS.payload}</h2>
					<p className="domain-panel__empty">
						{`Data removed on ${formatDate(event.redactedAt)}`}
					</p>
				</Card>
			)}
			<RawDataCard
				record={{ ...event, data: undefined }}
				table={TABLE}
				id={event.id}
			/>
		</DetailPage>
	);
};

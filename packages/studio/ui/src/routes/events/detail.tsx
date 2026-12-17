import { Card } from "@senly/ui/react/card";
import { getRouteApi, Link } from "@tanstack/react-router";
import { useRef } from "react";
import type { ReactElement } from "react";

import type {
	DeliverySummary,
	EventSkippedEndpoint,
} from "../../../../src/lanes/domain/contract";
import { DeliveryStatusBadge } from "../../components/delivery-columns";
import { DetailActions } from "../../components/detail-actions";
import {
	ActivityCard,
	AttentionBanner,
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
import type { SkeletonLayout } from "../../components/detail-page";
import type { DomainColumn } from "../../components/domain-columns";
import { JsonCard } from "../../components/json-card";
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import { RelatedPagedTable } from "../../components/related-table";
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
import { useEvent } from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import {
	DELIVERY_FILTER_LABELS,
	EVENT_DELIVERY_TABLE_COLUMNS,
} from "../webhooks/related-columns";
import { hostOf } from "../webhooks/search";
import { initialEventsSearch } from "./search";

const route = getRouteApi("/events/$id");

const TABLE = "events";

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

const SKELETON: SkeletonLayout = {
	main: [
		{ kind: "table", title: "Deliveries", rows: 2 },
		{ kind: "table", title: "Endpoints without a delivery", rows: 1 },
		{ kind: "table", title: "Activity", rows: 3 },
		{ kind: "json", title: "Payload" },
	],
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
				notFound="unknown_event"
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
		<DetailPage
			title={event.type}
			section="Events"
			header={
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
			}
			attention={
				failedDelivery === undefined ||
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
						{failureReason(deliveries)}
					</AttentionBanner>
				)
			}
			main={
				<>
					<RelatedPagedTable
						relation="events.deliveries"
						parentId={event.id}
						title="Deliveries"
						noun="deliveries"
						columns={EVENT_DELIVERY_TABLE_COLUMNS}
						filterLabels={DELIVERY_FILTER_LABELS}
					/>

					<RelatedRecords
						title="Endpoints without a delivery"
						columns={SKIPPED_COLUMNS}
						rows={skippedEndpoints}
						limit={25}
						empty="No endpoints without a delivery."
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
				</>
			}
		/>
	);
};

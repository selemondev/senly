import { Card } from "@senly/ui/card";
import { getRouteApi, Link } from "@tanstack/react-router";
import { useRef } from "react";
import type { ReactElement, ReactNode } from "react";

import {
	deliveryColumns,
	DeliveryStatusBadge,
} from "../../components/delivery-columns";
import { Field, FieldGrid, timeValue } from "../../components/detail-fields";
import {
	CreatedStamp,
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
} from "../../components/detail-page";
import type { SkeletonCard } from "../../components/detail-page";
import { JsonCard } from "../../components/json-card";
import { RelatedCard } from "../../components/related-cards";
import { formatDate } from "../../lib/domain-format";
import { useEvent } from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { deliveryAttemptsSummary } from "./format";
import { initialEventsSearch, objectRoute } from "./search";

const route = getRouteApi("/events/$id");

const DELIVERY_COLUMNS = deliveryColumns("event");

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 5 },
	{ kind: "table", title: "Deliveries", rows: 2 },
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

export const EventDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const detail = useEvent(client, id);
	const heading = useRef<HTMLHeadingElement>(null);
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

	const { event, deliveries } = detail.data;
	return (
		<DetailPage title={event.type} section="Events">
			<DetailHeader
				back={back}
				headingRef={heading}
				title={event.type}
				status={
					event.lastDeliveryStatus === null ? null : (
						<DeliveryStatusBadge status={event.lastDeliveryStatus} />
					)
				}
				meta={[<CreatedStamp key="created" iso={event.createdAt} />]}
				id={event.id}
				idSubject="event ID"
			/>
			<Card className="domain-card">
				<h2 className="domain-card__title">Details</h2>
				<FieldGrid>
					<Field
						label="Object"
						span="full"
						value={objectValue(event.objectType, event.objectId)}
					/>
					<Field label="API version" value={event.apiVersion} mono />
					<Field label="Idempotency key" value={event.idempotencyKey} mono />
					<Field label="Request ID" value={event.requestId} mono />
					<Field
						label="Last delivered"
						value={timeValue(event.lastDeliveredAt)}
						hideWhenNull
					/>
				</FieldGrid>
			</Card>
			<RelatedCard
				title="Deliveries"
				columns={DELIVERY_COLUMNS}
				rows={deliveries}
				summary={deliveryAttemptsSummary(event) ?? undefined}
				empty="No deliveries for this event yet."
			/>
			{event.redactedAt === null ? (
				<JsonCard
					title="Payload"
					sections={[{ label: "Payload", value: event.data }]}
				/>
			) : (
				<Card className="domain-card">
					<h2 className="domain-card__title">Payload</h2>
					<p className="domain-panel__empty">
						{`Data removed on ${formatDate(event.redactedAt)}`}
					</p>
				</Card>
			)}
		</DetailPage>
	);
};

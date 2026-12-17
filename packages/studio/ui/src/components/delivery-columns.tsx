import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";

import type { DeliverySummary } from "../../../src/lanes/domain/contract";
import {
	DELIVERY_STATUS_TONES,
	formatDuration,
	shortId,
	toneOf,
} from "../lib/domain-format";
import type { StatusTone } from "../lib/domain-format";
import { deliveryStatusLabel } from "../lib/domain-labels";
import { hostOf } from "../routes/webhooks/search";
import { CountCell, EmptyCell, IdCell } from "./cells";
import { idColumn } from "./domain-columns";
import type { DomainColumn } from "./domain-columns";
import { StatusBadge } from "./status-badge";
import { StreamTimeCell } from "./time-cell";

export type DeliveryScope = "all" | "endpoint" | "event";

export const responseCodeTone = (code: number | null): StatusTone => {
	if (code === null) return "neutral";
	if (code >= 200 && code < 300) return "positive";
	if (code >= 400 && code < 500) return "warning";
	if (code >= 500 && code < 600) return "negative";
	return "neutral";
};

export const DeliveryStatusBadge = ({
	status,
}: {
	status: string;
}): ReactElement => (
	<StatusBadge tone={toneOf(DELIVERY_STATUS_TONES, status)}>
		{deliveryStatusLabel(status)}
	</StatusBadge>
);

export const deliveryColumns = (
	scope: DeliveryScope,
): DomainColumn<DeliverySummary>[] => {
	const event: DomainColumn<DeliverySummary> = {
		id: "event",
		header: "Event",
		kind: "id",
		priority: 1,
		required: true,
		title: (delivery) => delivery.eventType ?? delivery.eventId,
		cell: (delivery) => (
			<Link
				to="/webhook-deliveries/$id"
				params={{ id: delivery.id }}
				state={scope === "all" ? { from: "list" } : undefined}
				className="domain-rows__link domain-cell__clip"
				translate="no"
			>
				{delivery.eventType ?? shortId(delivery.eventId)}
			</Link>
		),
	};
	const endpoint: DomainColumn<DeliverySummary> =
		scope === "event"
			? {
					id: "endpoint",
					header: "Endpoint",
					kind: "text",
					priority: 1,
					required: true,
					title: (delivery) => delivery.url,
					cell: (delivery) => (
						<Link
							to="/webhook-deliveries/$id"
							params={{ id: delivery.id }}
							className="domain-rows__link domain-cell__clip"
							translate="no"
						>
							{hostOf(delivery.url)}
						</Link>
					),
				}
			: {
					id: "endpoint",
					header: "Endpoint",
					kind: "text",
					priority: 3,
					title: (delivery) => delivery.url,
					cell: (delivery) => (
						<Link
							to="/webhooks/$id"
							params={{ id: delivery.endpointId }}
							className="domain-row-link"
						>
							<span className="domain-cell__clip domain-cell__clip--medium">
								{hostOf(delivery.url)}
							</span>
						</Link>
					),
				};
	const time: DomainColumn<DeliverySummary> = {
		id: "created",
		header: "Time",
		kind: "datetime",
		priority: 1,
		cell: (delivery) => <StreamTimeCell iso={delivery.createdAt} />,
	};
	const status: DomainColumn<DeliverySummary>[] = [
		{
			id: "status",
			header: "Status",
			kind: "status",
			priority: 1,
			cell: (delivery) => <DeliveryStatusBadge status={delivery.status} />,
		},
		{
			id: "code",
			header: "HTTP code",
			kind: "count",
			priority: 2,
			cell: (delivery) => <CountCell value={delivery.statusCode} />,
		},
	];
	const rest: DomainColumn<DeliverySummary>[] = [
		{
			id: "attempts",
			header: "Attempt",
			kind: "count",
			priority: 2,
			cell: (delivery) => <CountCell value={delivery.attempts} />,
		},
		{
			id: "duration",
			header: "Duration",
			kind: "count",
			priority: 3,
			cell: (delivery) =>
				delivery.responseTimeMs === null ? (
					<EmptyCell />
				) : (
					formatDuration(delivery.responseTimeMs)
				),
		},
		{
			id: "next-retry",
			header: "Next retry",
			kind: "datetime",
			priority: 2,
			cell: (delivery) =>
				delivery.status === "RETRYING" && delivery.nextRetryAt !== null ? (
					<StreamTimeCell iso={delivery.nextRetryAt} />
				) : (
					<EmptyCell />
				),
		},
	];
	const eventId: DomainColumn<DeliverySummary> = {
		id: "event-id",
		header: "Event ID",
		kind: "id",
		priority: 3,
		hiddenByDefault: true,
		cell: (delivery) => <IdCell value={delivery.eventId} subject="event ID" />,
	};
	const id = idColumn((delivery: DeliverySummary) => delivery.id);
	if (scope === "endpoint") return [time, ...status, event, ...rest, id];
	if (scope === "event") return [time, ...status, endpoint, ...rest, id];
	return [time, ...status, event, endpoint, ...rest, eventId, id];
};

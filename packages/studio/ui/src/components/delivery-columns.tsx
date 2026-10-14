import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";

import type { DeliverySummary } from "../../../src/lanes/domain/contract";
import { formatDuration, shortId, statusTone } from "../lib/domain-format";
import type { StatusTone } from "../lib/domain-format";
import { deliveryStatusLabel } from "../lib/domain-labels";
import { hostOf } from "../routes/webhooks/search";
import { idColumn } from "./domain-columns";
import type { DomainColumn } from "./domain-columns";
import { StatusBadge } from "./status-badge";
import { TimeCell } from "./time-cell";

export type DeliveryScope = "all" | "endpoint" | "event";

/** 2xx landed, 4xx the endpoint refused it, 5xx the endpoint broke; no response yet stays neutral. */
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
	<StatusBadge tone={statusTone(status)}>
		{deliveryStatusLabel(status)}
	</StatusBadge>
);

const COUNT = new Intl.NumberFormat("en-US");

const empty = (): ReactElement => <span className="domain-cell__empty">—</span>;

export const deliveryColumns = (
	scope: DeliveryScope,
): DomainColumn<DeliverySummary>[] => {
	const event: DomainColumn<DeliverySummary> = {
		id: "event",
		header: "Event",
		kind: "id",
		priority: 1,
		title: (delivery) => delivery.eventType ?? delivery.eventId,
		cell: (delivery) => (
			<Link
				to="/webhook-deliveries/$id"
				params={{ id: delivery.id }}
				// Only the Deliveries list is this page's "back"; other tables follow their own href.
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
					// The widest column hides first; at P2 the list scrolled sideways at 1024px.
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
			header: "Code",
			kind: "count",
			// P2 so ID, the label and Status fit a 390px phone without scrolling; Status carries the outcome.
			priority: 2,
			cell: (delivery) =>
				delivery.statusCode === null ? empty() : String(delivery.statusCode),
		},
	];
	const rest: DomainColumn<DeliverySummary>[] = [
		{
			id: "attempts",
			header: "Attempts",
			kind: "count",
			priority: 2,
			cell: (delivery) => COUNT.format(delivery.attempts),
		},
		{
			id: "duration",
			header: "Duration",
			kind: "count",
			priority: 3,
			cell: (delivery) =>
				delivery.responseTimeMs === null
					? empty()
					: formatDuration(delivery.responseTimeMs),
		},
		{
			id: "next-retry",
			header: "Next retry",
			kind: "datetime",
			// P2 so the narrowest cards hold their three P1 columns without scrolling.
			priority: 2,
			cell: (delivery) =>
				delivery.status === "RETRYING" && delivery.nextRetryAt !== null ? (
					<TimeCell iso={delivery.nextRetryAt} />
				) : (
					empty()
				),
		},
		{
			id: "created",
			header: "Created",
			kind: "datetime",
			priority: 3,
			cell: (delivery) => <TimeCell iso={delivery.createdAt} />,
		},
	];
	const id = idColumn((delivery: DeliverySummary) => delivery.id);
	if (scope === "endpoint") return [id, event, ...status, ...rest];
	if (scope === "event") return [id, endpoint, ...status, ...rest];
	return [id, event, ...status, endpoint, ...rest];
};

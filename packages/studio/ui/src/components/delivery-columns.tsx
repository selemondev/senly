import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";

import type { DeliverySummary } from "../../../src/lanes/domain/contract";
import { formatDuration, shortId, statusTone } from "../lib/domain-format";
import type { StatusTone } from "../lib/domain-format";
import { deliveryStatusLabel } from "../lib/domain-labels";
import { hostOf } from "../routes/webhooks/search";
import type { DomainColumn } from "./domain-columns";
import { StatusBadge } from "./status-badge";
import { TimeCell } from "./time-cell";

/** Which page a deliveries table sits on; the column equal to it is dropped. */
export type DeliveryScope = "all" | "endpoint" | "event";

/**
 * The response code's tone: a 2xx is the delivery landing, a 4xx/5xx the
 * endpoint refusing or failing; anything else (no response yet) stays quiet.
 */
export const responseCodeTone = (code: number | null): StatusTone => {
	if (code === null) return "neutral";
	if (code >= 200 && code < 300) return "positive";
	if (code >= 400 && code < 600) return "negative";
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

export type DeliveryWhen = { kind: "retry" | "delivered"; at: string };

/**
 * The one time worth a column: when it will retry while retrying, and when it
 * landed once it has. The worker stamps `deliveredAt` only on a 2xx.
 */
export const deliveryWhen = (
	delivery: Pick<DeliverySummary, "status" | "nextRetryAt" | "deliveredAt">,
): DeliveryWhen | null => {
	if (delivery.status === "RETRYING" && delivery.nextRetryAt !== null) {
		return { kind: "retry", at: delivery.nextRetryAt };
	}
	if (delivery.status === "SUCCEEDED" && delivery.deliveredAt !== null) {
		return { kind: "delivered", at: delivery.deliveredAt };
	}
	return null;
};

const COUNT = new Intl.NumberFormat("en-US");

const muted = (): ReactElement => <span className="domain-cell--muted">—</span>;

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
				// Only the Deliveries list is the delivery page's "back"; from an
				// endpoint's table the back link must follow its own href.
				state={scope === "all" ? { from: "list" } : undefined}
				className="domain-rows__link"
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
							className="domain-rows__link"
						>
							{hostOf(delivery.url)}
						</Link>
					),
				}
			: {
					id: "endpoint",
					header: "Endpoint",
					kind: "text",
					// The widest column; at P2 the deliveries list scrolled sideways at 1024.
					priority: 3,
					title: (delivery) => delivery.url,
					cell: (delivery) => (
						<Link
							to="/webhooks/$id"
							params={{ id: delivery.endpointId }}
							className="domain-row-link"
						>
							<span className="domain-cell__clip">{hostOf(delivery.url)}</span>
						</Link>
					),
				};
	const rest: DomainColumn<DeliverySummary>[] = [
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
			priority: 1,
			cell: (delivery) =>
				delivery.statusCode === null ? (
					muted()
				) : (
					<StatusBadge tone={responseCodeTone(delivery.statusCode)}>
						{delivery.statusCode}
					</StatusBadge>
				),
		},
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
			cell: (delivery) => formatDuration(delivery.responseTimeMs),
		},
		{
			id: "when",
			header: "Next retry / Delivered",
			kind: "datetime",
			// P2 so the narrowest cards hold their three P1 columns without scrolling.
			priority: 2,
			cell: (delivery) => {
				const when = deliveryWhen(delivery);
				if (when === null) return muted();
				return when.kind === "retry" ? (
					<TimeCell iso={when.at} prefix="Retry" />
				) : (
					<TimeCell iso={when.at} />
				);
			},
		},
		{
			id: "created",
			header: "Created",
			kind: "datetime",
			priority: 3,
			cell: (delivery) => <TimeCell iso={delivery.createdAt} />,
		},
	];
	if (scope === "endpoint") return [event, ...rest];
	if (scope === "event") return [endpoint, ...rest];
	return [event, endpoint, ...rest];
};

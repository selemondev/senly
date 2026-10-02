import { Badge } from "@senly/ui/badge";
import { Card } from "@senly/ui/card";
import { Skeleton } from "@senly/ui/skeleton";
import { getRouteApi, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import {
	deliveryColumns,
	DeliveryStatusBadge,
} from "../../components/delivery-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { JsonCode } from "../../components/json-code";
import { formatDateTime, orDash } from "../../lib/domain-format";
import { useEvent } from "../../lib/queries";
import { useBackToList } from "../customers/back-to-list";
import { useDomainClient } from "../customers/client";
import { IdChip } from "../customers/copy";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { initialEventsSearch, objectRoute } from "./search";

const route = getRouteApi("/events/$id");

const DELIVERY_COLUMNS = deliveryColumns("event");

/** Passthrough JSON the SDK owns; the detail displays, never interprets. */
const toJson = (value: unknown): string => JSON.stringify(value, null, 2);

/**
 * A labelled field in the Details card; `—` when the value is absent. A raw
 * identifier (`mono`) is set in the code face and kept out of translation. A
 * value that carries an `id` stays on one line, cut with an ellipsis and
 * whole in its title.
 */
const Field = ({
	label,
	mono = false,
	id,
	children,
}: {
	label: string;
	mono?: boolean;
	id?: string | null;
	children: ReactNode;
}): ReactElement => {
	const truncate = (id ?? "") !== "";
	return (
		<div className="domain-field">
			<span className="domain-field__label">{label}</span>
			<span
				className={[
					"domain-field__value",
					mono ? "domain-field__value--mono" : null,
					truncate ? "domain-field__value--truncate" : null,
				]
					.filter((name) => name !== null)
					.join(" ")}
				title={truncate ? (id ?? undefined) : undefined}
				translate={mono ? "no" : undefined}
			>
				{children}
			</span>
		</div>
	);
};

/**
 * The object an event happened to, in full: its type and whole id, linked to
 * its page where `objectRoute` names one. The list's `ObjectLink` shortens
 * both for a dense row; the record page keeps them readable and selectable.
 */
const ObjectRef = ({
	objectType,
	objectId,
}: {
	objectType: string | null;
	objectId: string | null;
}): ReactElement => {
	if (objectId === null) return <>—</>;
	const ref = objectRoute(objectType, objectId);
	if (ref === null) {
		return <>{objectType === null ? objectId : `${objectType} ${objectId}`}</>;
	}
	return (
		<Link to={ref.to} params={{ id: ref.id }} className="domain-field__link">
			{`${ref.objectType} ${ref.id}`}
		</Link>
	);
};

export const EventDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const detail = useEvent(client, id);
	const backToList = useBackToList();

	return (
		<div className="domain-detail">
			<div className="domain-detail__head">
				<Link
					to="/events"
					search={initialEventsSearch}
					className="domain-detail__back"
					onClick={backToList}
				>
					<ArrowLeft size={14} aria-hidden="true" />
					Events
				</Link>
			</div>

			{detail.error !== null ? (
				<DomainErrorPanel
					error={detail.error}
					onRetry={() => {
						void detail.refetch();
					}}
				/>
			) : detail.isPending ? (
				<Skeleton className="domain-detail__skeleton" />
			) : (
				(() => {
					const { event, deliveries } = detail.data;
					return (
						<>
							<div className="domain-detail__title">
								<h1 className="events-detail__type">{event.type}</h1>
								<IdChip id={event.id} label="Copy event id" />
							</div>

							<Card className="domain-card">
								<h2 className="domain-card__title">Details</h2>
								<div className="domain-fields">
									<Field
										label="Object"
										mono={event.objectId !== null}
										id={
											objectRoute(event.objectType, event.objectId)?.id ??
											event.objectId
										}
									>
										<ObjectRef
											objectType={event.objectType}
											objectId={event.objectId}
										/>
									</Field>
									<Field label="API version">{event.apiVersion}</Field>
									<Field
										label="Idempotency key"
										mono={event.idempotencyKey !== null}
									>
										{orDash(event.idempotencyKey)}
									</Field>
									<Field label="Request id" mono={event.requestId !== null}>
										{orDash(event.requestId)}
									</Field>
									<Field label="Created">
										{formatDateTime(event.createdAt)}
									</Field>
								</div>
							</Card>

							<Card className="domain-card">
								<h2 className="domain-card__title">Payload</h2>
								<div className="domain-card__json">
									<JsonCode value={toJson(event.data)} />
								</div>
							</Card>

							<Card className="domain-card">
								<h2 className="domain-card__title">
									Deliveries
									<Badge variant="secondary">{deliveries.length}</Badge>
								</h2>
								<div className="domain-fields">
									<Field label="Attempts">{event.deliveryCount}</Field>
									<Field label="Last status">
										{event.lastDeliveryStatus === null ? (
											"—"
										) : (
											<DeliveryStatusBadge status={event.lastDeliveryStatus} />
										)}
									</Field>
									<Field label="Succeeded">{event.successfulDeliveries}</Field>
									<Field label="Failed">{event.failedDeliveries}</Field>
									<Field label="Last attempt">
										{event.lastDeliveredAt === null
											? "—"
											: formatDateTime(event.lastDeliveredAt)}
									</Field>
								</div>
								<DomainListTable
									label="Deliveries"
									columns={DELIVERY_COLUMNS}
									rows={deliveries}
									pending={false}
									fetching={false}
									limit={deliveries.length}
									// The counters above are the event row's own and the rows are
									// read separately, so the empty copy follows the counters
									// rather than contradicting them.
									empty={
										event.deliveryCount === 0 ? (
											<DomainEmpty
												title="No deliveries"
												body="No webhook endpoint was subscribed to this event."
											/>
										) : (
											<DomainEmpty
												title="Delivery records are missing"
												body="This event shows delivery attempts, but no delivery records were found for it."
											/>
										)
									}
								/>
							</Card>
						</>
					);
				})()
			)}
		</div>
	);
};

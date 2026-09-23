import { Badge } from "@senly/ui/badge";
import { Card } from "@senly/ui/card";
import { Skeleton } from "@senly/ui/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@senly/ui/table";
import { getRouteApi, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import { JsonCode } from "../../components/json-code";
import {
	formatDateTime,
	orDash,
	shortId,
	statusTone,
} from "../../lib/domain-format";
import { useEvent } from "../../lib/queries";
import { useBackToList } from "../customers/back-to-list";
import { useDomainClient } from "../customers/client";
import { IdChip } from "../customers/copy";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { initialEventsSearch, paymentIntentIdOfObjectRef } from "./search";

const route = getRouteApi("/events/$id");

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

/** The object an event happened to, linked where that object has a page. */
const ObjectRef = ({
	objectType,
	objectId,
}: {
	objectType: string | null;
	objectId: string | null;
}): ReactElement => {
	if (objectType === null || objectId === null) return <>—</>;
	const intentId = paymentIntentIdOfObjectRef(objectType, objectId);
	if (intentId === null) {
		return (
			<>
				{objectType}{" "}
				<span className="events-object__id" translate="no">
					{objectId}
				</span>
			</>
		);
	}
	return (
		<Link
			to="/payment-intents/$id"
			params={{ id: intentId }}
			className="domain-field__link"
		>
			{objectType}{" "}
			<span className="events-object__id" translate="no">
				{intentId}
			</span>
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
										id={
											event.objectType === null
												? null
												: (paymentIntentIdOfObjectRef(
														event.objectType,
														event.objectId,
													) ?? event.objectId)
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
											<Badge
												variant="secondary"
												className="domain-status"
												data-tone={statusTone(event.lastDeliveryStatus)}
											>
												{event.lastDeliveryStatus}
											</Badge>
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
								{deliveries.length === 0 ? (
									// The attempt counters above are the event row's own; the
									// rows below are read separately. When the counters say an
									// attempt happened but no row came back, saying nobody
									// subscribed would contradict the card.
									<p className="domain-panel__empty">
										{event.deliveryCount === 0
											? "No webhook was subscribed to this event."
											: "No delivery records were found for this event."}
									</p>
								) : (
									<Table className="domain-related-table">
										<TableHeader>
											<TableRow>
												<TableHead>Delivery</TableHead>
												<TableHead>Endpoint</TableHead>
												<TableHead>Status</TableHead>
												<TableHead className="domain-cell--amount">
													Attempts
												</TableHead>
												<TableHead>Status code</TableHead>
												<TableHead>Delivered at</TableHead>
											</TableRow>
										</TableHeader>
										<TableBody>
											{deliveries.map((delivery) => (
												<TableRow key={delivery.id}>
													<TableCell>
														<Link
															to="/webhook-deliveries/$id"
															params={{ id: delivery.id }}
															className="domain-row-link"
															title={delivery.id}
														>
															<span className="domain-row-link__id">
																{shortId(delivery.id)}
															</span>
														</Link>
													</TableCell>
													<TableCell>
														<Link
															to="/webhooks/$id"
															params={{ id: delivery.endpointId }}
															className="domain-row-link"
															title={delivery.endpointId}
														>
															<span className="domain-row-link__id">
																{shortId(delivery.endpointId)}
															</span>
														</Link>
													</TableCell>
													<TableCell>
														<Badge
															variant="secondary"
															className="domain-status"
															data-tone={statusTone(delivery.status)}
														>
															{delivery.status}
														</Badge>
													</TableCell>
													<TableCell className="domain-cell--amount">
														{delivery.attempts}
													</TableCell>
													<TableCell className="domain-cell--muted">
														{delivery.statusCode === null
															? "—"
															: delivery.statusCode}
													</TableCell>
													<TableCell title={delivery.deliveredAt ?? undefined}>
														{delivery.deliveredAt === null
															? "—"
															: formatDateTime(delivery.deliveredAt)}
													</TableCell>
												</TableRow>
											))}
										</TableBody>
									</Table>
								)}
							</Card>
						</>
					);
				})()
			)}
		</div>
	);
};

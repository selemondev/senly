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
import {
	getRouteApi,
	Link,
	useLocation,
	useRouter,
} from "@tanstack/react-router";
import { ArrowLeft, Check, Copy } from "lucide-react";
import { useState } from "react";
import type { ReactElement, ReactNode } from "react";

import { JsonCode } from "../../components/json-code";
import {
	formatDateTime,
	orDash,
	shortId,
	statusTone,
} from "../../lib/domain-format";
import { useEvent } from "../../lib/queries";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { initialEventsSearch, objectRefHref } from "./search";

const route = getRouteApi("/events/$id");

const COPIED_MS = 1600;

/** A one-off id copy button; the domain detail's only interactive chrome. */
const useCopy = (): {
	copied: boolean;
	copy: (value: string) => void;
} => {
	const [copied, setCopied] = useState(false);
	const copy = (value: string): void => {
		void navigator.clipboard
			?.writeText(value)
			.then(() => {
				setCopied(true);
				setTimeout(() => setCopied(false), COPIED_MS);
			})
			.catch(() => undefined);
	};
	return { copied, copy };
};

/** Passthrough JSON the SDK owns; the detail displays, never interprets. */
const toJson = (value: unknown): string => JSON.stringify(value, null, 2);

/** A labelled field in the Details card; `—` when the value is absent. */
const Field = ({
	label,
	children,
}: {
	label: string;
	children: ReactNode;
}): ReactElement => (
	<div className="domain-field">
		<span className="domain-field__label">{label}</span>
		<span className="domain-field__value">{children}</span>
	</div>
);

/** The object an event happened to, linked where that object has a page. */
const ObjectRef = ({
	objectType,
	objectId,
}: {
	objectType: string | null;
	objectId: string | null;
}): ReactElement => {
	if (objectType === null || objectId === null) return <>—</>;
	const href = objectRefHref(objectType, objectId);
	if (href === null) {
		return (
			<>
				{objectType} {objectId}
			</>
		);
	}
	return (
		<Link to="/payment-intents/$id" params={{ id: objectId }}>
			{objectType} {objectId}
		</Link>
	);
};

export const EventDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const detail = useEvent(client, id);
	const { copied, copy } = useCopy();
	const router = useRouter();
	const location = useLocation();

	return (
		<div className="domain-detail">
			<div className="domain-detail__head">
				<Link
					to="/events"
					search={initialEventsSearch}
					className="domain-detail__back"
					onClick={(event) => {
						if (
							event.defaultPrevented ||
							event.button !== 0 ||
							event.metaKey ||
							event.ctrlKey ||
							event.shiftKey ||
							event.altKey ||
							location.state.from !== "list" ||
							!router.history.canGoBack()
						)
							return;
						event.preventDefault();
						router.history.back();
					}}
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
								<span>{event.type}</span>
								<button
									type="button"
									className="domain-idchip"
									aria-label="Copy event id"
									onClick={() => copy(event.id)}
								>
									<code>{event.id}</code>
									{copied ? (
										<Check size={12} aria-hidden="true" />
									) : (
										<Copy size={12} aria-hidden="true" />
									)}
								</button>
							</div>

							<Card className="domain-card">
								<h2 className="domain-card__title">Details</h2>
								<div className="domain-fields">
									<Field label="Object">
										<ObjectRef
											objectType={event.objectType}
											objectId={event.objectId}
										/>
									</Field>
									<Field label="API version">{event.apiVersion}</Field>
									<Field label="Idempotency key">
										{orDash(event.idempotencyKey)}
									</Field>
									<Field label="Request id">{orDash(event.requestId)}</Field>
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
									<Badge variant="secondary">{event.deliveryCount}</Badge>
								</h2>
								<div className="domain-fields">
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
									<Field label="Last delivered at">
										{event.lastDeliveredAt === null
											? "—"
											: formatDateTime(event.lastDeliveredAt)}
									</Field>
								</div>
								{deliveries.length === 0 ? (
									<p className="domain-empty__body">
										No webhook was subscribed to this event.
									</p>
								) : (
									<Table className="domain-rows__table">
										<TableHeader>
											<TableRow>
												<TableHead>Delivery</TableHead>
												<TableHead>Endpoint</TableHead>
												<TableHead>Status</TableHead>
												<TableHead>Attempts</TableHead>
												<TableHead>Status code</TableHead>
												<TableHead>Delivered at</TableHead>
											</TableRow>
										</TableHeader>
										<TableBody>
											{deliveries.map((delivery) => (
												<TableRow key={delivery.id}>
													<TableCell
														className="domain-rows__id"
														title={delivery.id}
													>
														<Link
															to="/webhook-deliveries/$id"
															params={{ id: delivery.id }}
														>
															{shortId(delivery.id)}
														</Link>
													</TableCell>
													<TableCell
														className="domain-rows__id"
														title={delivery.endpointId}
													>
														<Link
															to="/webhooks/$id"
															params={{ id: delivery.endpointId }}
														>
															{shortId(delivery.endpointId)}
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
													<TableCell>{delivery.attempts}</TableCell>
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

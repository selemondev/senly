import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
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
import { ArrowLeft, ChevronLeft, ChevronRight } from "lucide-react";
import { useMemo } from "react";
import type { ReactElement, ReactNode } from "react";

import { JsonCode } from "../../components/json-code";
import {
	formatDateTime,
	orDash,
	shortId,
	statusTone,
} from "../../lib/domain-format";
import { useDeliveryList, useWebhookEndpoint } from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { IdChip } from "../customers/copy";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import {
	deliveryQueryFromEndpointSearch,
	hostOf,
	initialWebhooksSearch,
} from "./search";
import type { EndpointDeliveriesSearch } from "./search";

const route = getRouteApi("/webhooks/$id");

/** Passthrough JSON the provider owns; the detail displays, never interprets. */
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

/** The delivery table's headers, in the order a reader scans an attempt. */
const DELIVERY_HEADERS = [
	"Delivery",
	"Status",
	"Attempts",
	"Status code",
	"Delivered at",
	"Trigger",
];

export const WebhookEndpointDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const detail = useWebhookEndpoint(client, id);

	const deliveriesQuery = useMemo(
		() => deliveryQueryFromEndpointSearch(id, search),
		[id, search],
	);
	const deliveries = useDeliveryList(client, deliveriesQuery);

	const setDeliveriesSearch = (
		patch: Partial<EndpointDeliveriesSearch>,
	): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	const rows = deliveries.data?.data ?? [];
	const hasMore = deliveries.data?.hasMore ?? false;
	const first = rows[0];
	const last = rows[rows.length - 1];
	// One hop at a time: `hasMore` reports the page you paged into, so which
	// button it enables flips with the direction of the last step.
	const goingNewer = search.deliveriesDirection === "newer";
	const canOlder = goingNewer ? rows.length > 0 : hasMore;
	const canNewer = goingNewer ? hasMore : search.deliveriesCursor !== undefined;

	const openDelivery = (deliveryId: string): void => {
		void navigate({
			to: "/webhook-deliveries/$id",
			params: { id: deliveryId },
		});
	};

	return (
		<div className="domain-detail">
			<div className="domain-detail__head">
				<Link
					to="/webhooks"
					search={initialWebhooksSearch}
					className="domain-detail__back"
				>
					<ArrowLeft size={14} aria-hidden="true" />
					Webhook endpoints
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
					const { endpoint } = detail.data;
					return (
						<>
							<div className="domain-detail__title">
								<h1 className="webhook-endpoint__host" title={endpoint.url}>
									{hostOf(endpoint.url)}
								</h1>
								<Badge
									variant="secondary"
									className="domain-status"
									data-tone={endpoint.isActive ? "positive" : "neutral"}
								>
									{endpoint.isActive ? "Active" : "Inactive"}
								</Badge>
								<IdChip id={endpoint.id} label="Copy webhook endpoint id" />
							</div>

							<Card className="domain-card">
								<h2 className="domain-card__title">Details</h2>
								<div className="domain-fields">
									<Field label="URL">{endpoint.url}</Field>
									<Field label="Description">
										{orDash(endpoint.description)}
									</Field>
									<Field label="Event shape">{endpoint.eventShape}</Field>
									<Field label="API version">{endpoint.apiVersion}</Field>
									<Field label="Created">
										{formatDateTime(endpoint.createdAt)}
									</Field>
									<Field label="Updated">
										{formatDateTime(endpoint.updatedAt)}
									</Field>
								</div>
								<div className="domain-card__json">
									<h3 className="domain-card__subtitle">Enabled events</h3>
									{endpoint.enabledEvents.length === 0 ? (
										<p className="domain-panel__empty">
											This endpoint subscribes to every event type.
										</p>
									) : (
										<div className="domain-chip-group">
											{endpoint.enabledEvents.map((eventType) => (
												<Badge
													key={eventType}
													variant="outline"
													className="domain-chip"
												>
													<span className="domain-chip__value">
														{eventType}
													</span>
												</Badge>
											))}
										</div>
									)}
								</div>
								<div className="domain-card__json">
									<h3 className="domain-card__subtitle">Metadata</h3>
									<JsonCode value={toJson(endpoint.metadata)} />
								</div>
							</Card>

							<Card className="domain-card">
								<h2 className="domain-card__title">Deliveries</h2>
								{deliveries.error !== null ? (
									<DomainErrorPanel
										error={deliveries.error}
										onRetry={() => {
											void deliveries.refetch();
										}}
									/>
								) : (
									<>
										<div
											className="webhook-endpoint__deliveries"
											data-busy={deliveries.isFetching}
										>
											<Table className="domain-related-table">
												<TableHeader>
													<TableRow>
														{DELIVERY_HEADERS.map((header) => (
															<TableHead key={header}>{header}</TableHead>
														))}
													</TableRow>
												</TableHeader>
												<TableBody>
													{deliveries.isPending ? (
														Array.from({ length: 6 }, (_, row) => (
															<TableRow key={row} aria-busy>
																{DELIVERY_HEADERS.map((header) => (
																	<TableCell key={header}>
																		<Skeleton className="domain-line" />
																	</TableCell>
																))}
															</TableRow>
														))
													) : rows.length === 0 ? (
														<TableRow className="domain-rows__row--empty">
															<TableCell colSpan={DELIVERY_HEADERS.length}>
																<p className="domain-panel__empty">
																	No deliveries have been sent to this endpoint.
																</p>
															</TableCell>
														</TableRow>
													) : (
														rows.map((delivery) => (
															<TableRow
																key={delivery.id}
																className="domain-rows__row--link"
																// The row opens the delivery for the pointer; the
																// id is the real link for keyboard and new-tab use.
																onClick={(event) => {
																	if (
																		event.target instanceof Element &&
																		event.target.closest("a") !== null
																	)
																		return;
																	openDelivery(delivery.id);
																}}
															>
																<TableCell
																	className="domain-rows__id"
																	title={delivery.id}
																	translate="no"
																>
																	<Link
																		to="/webhook-deliveries/$id"
																		params={{ id: delivery.id }}
																		className="domain-rows__link"
																		aria-label={`Open delivery ${delivery.id}`}
																	>
																		{shortId(delivery.id)}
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
																<TableCell
																	className="domain-cell--muted"
																	title={delivery.deliveredAt ?? undefined}
																>
																	{delivery.deliveredAt === null
																		? "—"
																		: formatDateTime(delivery.deliveredAt)}
																</TableCell>
																<TableCell className="domain-cell--muted">
																	{delivery.trigger}
																</TableCell>
															</TableRow>
														))
													)}
												</TableBody>
											</Table>
										</div>

										<div className="domain-pager">
											<span className="domain-pager__range" />
											<div className="domain-pager__controls">
												<Button
													variant="outline"
													size="icon"
													aria-label="Newer deliveries"
													disabled={!canNewer || first === undefined}
													focusableWhenDisabled
													onClick={() =>
														setDeliveriesSearch({
															deliveriesCursor: first?.id,
															deliveriesDirection: "newer",
														})
													}
												>
													<ChevronLeft size={14} aria-hidden="true" />
												</Button>
												<Button
													variant="outline"
													size="icon"
													aria-label="Older deliveries"
													disabled={!canOlder || last === undefined}
													focusableWhenDisabled
													onClick={() =>
														setDeliveriesSearch({
															deliveriesCursor: last?.id,
															deliveriesDirection: "older",
														})
													}
												>
													<ChevronRight size={14} aria-hidden="true" />
												</Button>
											</div>
										</div>
									</>
								)}
							</Card>
						</>
					);
				})()
			)}
		</div>
	);
};

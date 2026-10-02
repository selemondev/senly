import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { getRouteApi } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useMemo, useRef } from "react";
import type { ReactElement } from "react";

import { deliveryColumns } from "../../components/delivery-columns";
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
import { StatusBadge } from "../../components/status-badge";
import { cursorPager, showingLabel } from "../../lib/cursor-pager";
import { sentenceCase } from "../../lib/domain-labels";
import { useDeliveryList, useWebhookEndpoint } from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";
import {
	DELIVERIES_LIMIT,
	deliveryQueryFromEndpointSearch,
	hostOf,
	initialWebhooksSearch,
} from "./search";
import type { EndpointDeliveriesSearch } from "./search";

const route = getRouteApi("/webhooks/$id");

const DELIVERY_COLUMNS = deliveryColumns("endpoint");

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 6 },
	{ kind: "table", title: "Deliveries", rows: 5 },
	{ kind: "json", title: "Metadata" },
];

export const WebhookEndpointDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const detail = useWebhookEndpoint(client, id);
	const heading = useRef<HTMLHeadingElement>(null);

	const deliveriesQuery = useMemo(
		() => deliveryQueryFromEndpointSearch(id, search),
		[id, search],
	);
	const deliveries = useDeliveryList(client, deliveriesQuery);

	const back = (
		<DetailBackLink
			to="/webhooks"
			search={{ ...initialWebhooksSearch, view: "endpoints" }}
		>
			Webhook endpoints
		</DetailBackLink>
	);

	if (detail.error !== null) {
		return (
			<DetailError
				back={back}
				section="Webhook endpoints"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}
	// The first page of deliveries is part of the first paint: a table that
	// lands after the page would first claim the endpoint has no deliveries.
	if (
		detail.data === undefined ||
		(deliveries.data === undefined && deliveries.error === null)
	) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const { endpoint } = detail.data;
	const setDeliveriesSearch = (
		patch: Partial<EndpointDeliveriesSearch>,
	): void => {
		// state: true keeps the list-origin marker the back link needs.
		void navigate({
			search: (prev) => ({ ...prev, ...patch }),
			replace: true,
			state: true,
		});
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
	// The card's cursor carries no page number, so past the first page the
	// label counts the rows on screen rather than guessing a range.
	const range = showingLabel(
		cursorPager(
			{
				starting_after: goingNewer ? undefined : search.deliveriesCursor,
				ending_before: goingNewer ? search.deliveriesCursor : undefined,
			},
			DELIVERIES_LIMIT,
			deliveries.data,
		),
	);
	const host = hostOf(endpoint.url);

	return (
		<DetailPage title={host} section="Webhook endpoints">
			<DetailHeader
				back={back}
				headingRef={heading}
				title={host}
				titleHint={endpoint.url}
				status={
					<StatusBadge tone={endpoint.isActive ? "positive" : "neutral"}>
						{endpoint.isActive ? "Active" : "Inactive"}
					</StatusBadge>
				}
				meta={[<CreatedStamp key="created" iso={endpoint.createdAt} />]}
				id={endpoint.id}
				idLabel="Copy webhook endpoint id"
			/>
			<Card className="domain-card">
				<h2 className="domain-card__title">Details</h2>
				<FieldGrid>
					<Field label="URL" value={endpoint.url} span="full" mono />
					<Field label="Description" value={endpoint.description} />
					<Field
						label="Event shape"
						value={sentenceCase(endpoint.eventShape)}
					/>
					<Field label="API version" value={endpoint.apiVersion} mono />
					<Field label="Updated" value={timeValue(endpoint.updatedAt)} />
					<Field
						label="Enabled events"
						span="full"
						value={
							// Dispatch matches with jsonb containment, so an empty list
							// subscribes to nothing rather than to everything.
							endpoint.enabledEvents.length === 0 ? (
								"None, so this endpoint receives no deliveries."
							) : (
								<span className="domain-chip-group">
									{endpoint.enabledEvents.map((eventType) => (
										<Badge
											key={eventType}
											variant="outline"
											className="domain-chip"
										>
											<span className="domain-chip__value" translate="no">
												{eventType}
											</span>
										</Badge>
									))}
								</span>
							)
						}
					/>
				</FieldGrid>
			</Card>
			{deliveries.error !== null ? (
				<Card className="domain-card">
					<h2 className="domain-card__title">Deliveries</h2>
					<DomainErrorPanel
						error={deliveries.error}
						onRetry={() => void deliveries.refetch()}
						showBack={false}
					/>
				</Card>
			) : (
				<RelatedCard
					title="Deliveries"
					busy={deliveries.isFetching}
					columns={DELIVERY_COLUMNS}
					rows={rows}
					empty="No deliveries to this endpoint yet."
					footer={
						canNewer || canOlder ? (
							<div className="domain-pager">
								{range === null ? null : (
									<span className="domain-pager__range">{range}</span>
								)}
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
						) : null
					}
				/>
			)}
			<JsonCard
				title="Metadata"
				sections={[{ label: "Metadata", value: endpoint.metadata }]}
			/>
		</DetailPage>
	);
};

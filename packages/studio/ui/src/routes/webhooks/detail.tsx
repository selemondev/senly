import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { toast } from "@senly/ui/toast";
import { getRouteApi } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, KeyRound, Power } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import { deliveryColumns } from "../../components/delivery-columns";
import { DetailActions } from "../../components/detail-actions";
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
import { cursorPager, showingLabel } from "../../lib/cursor-pager";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import { sentenceCase } from "../../lib/domain-labels";
import {
	useDeliveryList,
	useEnableWebhookEndpoint,
	useWebhookEndpoint,
} from "../../lib/queries";
import { useNow } from "../../lib/use-now";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";
import {
	EndpointStatusBadge,
	RotateSecretDialog,
	SigningSecretValue,
} from "./endpoint";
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
	{ kind: "fields", title: "Details", count: 8 },
	{ kind: "table", title: "Deliveries", rows: 5 },
	{ kind: "json", title: "Metadata" },
];

export const WebhookEndpointDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const detail = useWebhookEndpoint(client, id);
	const enable = useEnableWebhookEndpoint(client);
	const [rotating, setRotating] = useState(false);
	const heading = useRef<HTMLHeadingElement>(null);
	const now = useNow();

	const loaded = detail.data?.endpoint;
	const paletteSecret =
		loaded === undefined || handshake.readOnly
			? null
			: loaded.sharedSecret
				? "Use own secret…"
				: "Rotate secret…";
	const actions = useMemo<StudioAction[]>(
		() =>
			paletteSecret === null
				? []
				: [
						{
							id: "webhook-endpoint.secret",
							label: paletteSecret,
							group: "This page",
							keywords: ["signing secret", "rotate", "whsec"],
							run: () => setRotating(true),
						},
					],
		[paletteSecret],
	);
	useRegisterActions(actions);

	const enableEndpoint = (): void => {
		if (enable.isPending) return;
		enable.mutate(id, {
			onSuccess: (updated) => {
				heading.current?.focus({ preventScroll: true });
				toast.success({
					title: "Endpoint enabled",
					description: `${hostOf(updated.url)} receives new deliveries. Deliveries that failed while it was disabled stay failed.`,
				});
			},
		});
	};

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
			Webhooks
		</DetailBackLink>
	);

	if (detail.error !== null) {
		return (
			<DetailError
				back={back}
				section="Webhooks"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}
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
	const goingNewer = search.deliveriesDirection === "newer";
	const canOlder = goingNewer ? rows.length > 0 : hasMore;
	const canNewer = goingNewer ? hasMore : search.deliveriesCursor !== undefined;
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
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;
	const previousSecretExpires =
		endpoint.previousSecretExpiresAt !== null &&
		Date.parse(endpoint.previousSecretExpiresAt) > now.getTime()
			? endpoint.previousSecretExpiresAt
			: null;
	const throttledUntil =
		endpoint.throttledUntil !== null &&
		Date.parse(endpoint.throttledUntil) > now.getTime()
			? endpoint.throttledUntil
			: null;

	return (
		<DetailPage title={host} section="Webhooks">
			<DetailHeader
				back={back}
				headingRef={heading}
				title={host}
				titleHint={endpoint.url}
				status={
					<EndpointStatusBadge endpoint={endpoint} form="detail" now={now} />
				}
				meta={[<CreatedStamp key="created" iso={endpoint.createdAt} />]}
				id={endpoint.id}
				idSubject="webhook endpoint ID"
				actions={
					<DetailActions
						menuLabel="More endpoint actions"
						primary={
							endpoint.isActive
								? undefined
								: {
										id: "enable",
										label: "Enable endpoint",
										icon: <Power aria-hidden="true" data-icon="inline-start" />,
										disabledReason: readOnly,
										pending: enable.isPending,
										onSelect: enableEndpoint,
									}
						}
						secondary={[
							{
								id: "secret",
								label: endpoint.sharedSecret
									? "Use own secret…"
									: "Rotate secret…",
								icon: <KeyRound aria-hidden="true" data-icon="inline-start" />,
								disabledReason: readOnly,
								onSelect: () => setRotating(true),
							},
						]}
					/>
				}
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
						label="Signing secret"
						span="full"
						value={<SigningSecretValue client={client} endpoint={endpoint} />}
					/>
					<Field
						label="Previous secret expires"
						value={timeValue(previousSecretExpires)}
						hideWhenNull
					/>
					<Field
						label="Failing since"
						value={timeValue(endpoint.failingSince)}
						hideWhenNull
					/>
					<Field
						label="Throttled until"
						value={timeValue(throttledUntil)}
						hideWhenNull
					/>
					<Field
						label="Enabled events"
						span="full"
						value={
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
										<ChevronLeft aria-hidden="true" />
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
										<ChevronRight aria-hidden="true" />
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
			<RotateSecretDialog
				client={client}
				endpoint={endpoint}
				open={rotating}
				onOpenChange={setRotating}
			/>
		</DetailPage>
	);
};

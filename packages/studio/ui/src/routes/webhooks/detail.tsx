import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { toast } from "@senly/ui/toast";
import { ToggleGroup, ToggleGroupItem } from "@senly/ui/toggle-group";
import { getRouteApi } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, KeyRound, Power, Send } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type { DeliveryStatus } from "../../../../src/lanes/domain/contract";
import { deliveryColumns } from "../../components/delivery-columns";
import { DetailActions } from "../../components/detail-actions";
import { timeValue } from "../../components/detail-fields";
import {
	ActivityCard,
	AttentionBanner,
	KeyFacts,
	MetadataCard,
	RawDataCard,
} from "../../components/detail-layout";
import {
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
} from "../../components/detail-page";
import type { SkeletonCard } from "../../components/detail-page";
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import { RelatedCard } from "../../components/related-cards";
import { TimeCell } from "../../components/time-cell";
import { cursorPager, showingLabel } from "../../lib/cursor-pager";
import type { ActivityRow } from "../../lib/detail-activity";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import { formatDate } from "../../lib/domain-format";
import { deliveryStatusLabel, sentenceCase } from "../../lib/domain-labels";
import {
	useDeliveryList,
	useEnableWebhookEndpoint,
	useSendWebhookEndpointTest,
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
import { endpointUrlHint, payloadStyleHint } from "./hints";
import {
	DELIVERIES_LIMIT,
	deliveryQueryFromEndpointSearch,
	hostOf,
	initialWebhooksSearch,
} from "./search";
import type { EndpointDeliveriesSearch } from "./search";

const route = getRouteApi("/webhooks/$id");

const DELIVERY_COLUMNS = deliveryColumns("endpoint");

const TABLE = "webhook_endpoints";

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
	const sendTest = useSendWebhookEndpointTest(client);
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
	useOpenInDatabaseAction({
		table: TABLE,
		id,
		enabled: detail.error === null && detail.data !== undefined,
	});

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

	const statusFilters: ReadonlyArray<{
		value: "ALL" | DeliveryStatus;
		label: string;
	}> = [
		{ value: "ALL", label: "All" },
		{ value: "FAILED", label: "Failed" },
		{ value: "RETRYING", label: "Retrying" },
		{ value: "SUCCEEDED", label: "Succeeded" },
		{ value: "PENDING", label: "Pending" },
	];
	const newestPage =
		search.deliveriesCursor === undefined &&
		search.deliveriesStatus === undefined;
	const succeeded = rows.filter((row) => row.status === "SUCCEEDED").length;
	const latestDelivery = newestPage ? first : undefined;
	const urlHint = endpointUrlHint({
		url: endpoint.url,
		lastDelivery:
			latestDelivery === undefined
				? null
				: {
						id: latestDelivery.id,
						status: latestDelivery.status,
						statusCode: latestDelivery.statusCode,
						at: latestDelivery.createdAt,
					},
	});
	const disabledText = {
		gone: `${host} answered 410 Gone, so Senly disabled this endpoint.`,
		failing: `Deliveries kept failing, so Senly disabled this endpoint${endpoint.failingSince === null ? "" : ` after ${formatDate(endpoint.failingSince)}`}.`,
		manual: "This endpoint was disabled and receives no deliveries.",
	} satisfies Record<"gone" | "failing" | "manual", string>;
	const activity: ActivityRow[] = [
		{
			id: `${endpoint.id}:created`,
			kind: "timeline",
			at: endpoint.createdAt,
			title: "Endpoint created",
			detail: endpoint.url,
		},
		...(endpoint.failingSince === null
			? []
			: [
					{
						id: `${endpoint.id}:failing`,
						kind: "timeline" as const,
						at: endpoint.failingSince,
						title: "Deliveries started failing",
						status: { label: "Failing", tone: "warning" as const },
					},
				]),
		...(endpoint.disabledAt === null
			? []
			: [
					{
						id: `${endpoint.id}:disabled`,
						kind: "timeline" as const,
						at: endpoint.disabledAt,
						title: "Endpoint disabled",
						detail: disabledText[endpoint.disabledReason ?? "manual"],
						status: { label: "Disabled", tone: "negative" as const },
					},
				]),
	];

	return (
		<DetailPage title={host} section="Webhooks">
			<DetailHeader
				back={back}
				headingRef={heading}
				recordType="Webhook endpoint"
				title={host}
				titleHint={endpoint.url}
				status={
					<EndpointStatusBadge endpoint={endpoint} form="detail" now={now} />
				}
				createdAt={endpoint.createdAt}
				updatedAt={endpoint.updatedAt}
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
							{
								id: "send-test",
								label: "Send test event",
								icon: <Send aria-hidden="true" data-icon="inline-start" />,
								disabledReason:
									readOnly ??
									(endpoint.isActive
										? null
										: "Enable the endpoint to send a test event"),
								pending: sendTest.isPending,
								onSelect: () =>
									sendTest.mutate(endpoint.id, {
										onSuccess: (delivery) =>
											toast.success({
												title: "Test event sent",
												description: `Delivery ${deliveryStatusLabel(delivery.status)}`,
											}),
									}),
							},
						]}
						menu={[openInDatabaseMenuItem({ table: TABLE, id: endpoint.id })]}
					/>
				}
			/>
			{!endpoint.isActive ? (
				<AttentionBanner title="This endpoint is disabled">
					{disabledText[endpoint.disabledReason ?? "manual"]} New events are not
					delivered here. Use Enable endpoint to resume. Deliveries that failed
					while it was disabled stay failed.
				</AttentionBanner>
			) : throttledUntil === null ? (
				endpoint.failingSince === null ? null : (
					<AttentionBanner tone="warning" title="This endpoint is failing">
						Deliveries to {host} have failed since{" "}
						{formatDate(endpoint.failingSince)}. Senly disables an endpoint that
						keeps failing. Check that the server is running and answers with a
						2xx status, then filter the deliveries below by Failed.
					</AttentionBanner>
				)
			) : (
				<AttentionBanner tone="warning" title="This endpoint is throttled">
					{host} asked Senly to slow down. Deliveries resume at{" "}
					<TimeCell iso={throttledUntil} />.
				</AttentionBanner>
			)}
			<KeyFacts
				facts={[
					{ label: "URL", value: endpoint.url, span: "full", mono: true },
					{
						label: "Address note",
						value: urlHint,
						span: "full",
						hideWhenNull: true,
					},
					{ label: "Description", value: endpoint.description },
					{
						label: "Event shape",
						value: sentenceCase(endpoint.eventShape),
						title: payloadStyleHint(endpoint.eventShape) ?? undefined,
					},
					{
						label: "Recent deliveries",
						value:
							newestPage && rows.length > 0
								? `${succeeded} of ${rows.length} succeeded`
								: null,
						hideWhenNull: true,
					},
					{ label: "API version", value: endpoint.apiVersion, mono: true },
					{
						label: "Signing secret",
						span: "full",
						value: <SigningSecretValue client={client} endpoint={endpoint} />,
					},
					{
						label: "Previous secret expires",
						value: timeValue(previousSecretExpires),
						hideWhenNull: true,
					},
					{
						label: "Enabled events",
						span: "full",
						value:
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
							),
					},
				]}
			/>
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
					empty={
						search.deliveriesStatus === undefined
							? "No deliveries to this endpoint yet. Events it is subscribed to appear here once they are emitted."
							: `No ${deliveryStatusLabel(search.deliveriesStatus).toLowerCase()} deliveries to this endpoint.`
					}
					actions={
						<ToggleGroup
							aria-label="Filter deliveries by status"
							value={[search.deliveriesStatus ?? "ALL"]}
							onValueChange={(next: unknown[]) => {
								const chosen = statusFilters.find(
									(filter) => filter.value === next[0],
								);
								if (chosen === undefined) return;
								setDeliveriesSearch({
									deliveriesStatus:
										chosen.value === "ALL" ? undefined : chosen.value,
									deliveriesCursor: undefined,
									deliveriesDirection: undefined,
								});
							}}
						>
							{statusFilters.map((filter) => (
								<ToggleGroupItem key={filter.value} value={filter.value}>
									{filter.label}
								</ToggleGroupItem>
							))}
						</ToggleGroup>
					}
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
			<ActivityCard rows={activity} record="endpoint" />
			<MetadataCard metadata={endpoint.metadata} />
			<RawDataCard record={endpoint} table={TABLE} id={endpoint.id} />
			<RotateSecretDialog
				client={client}
				endpoint={endpoint}
				open={rotating}
				onOpenChange={setRotating}
			/>
		</DetailPage>
	);
};

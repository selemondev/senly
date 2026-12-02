import { Badge } from "@senly/ui/react/badge";
import { toast } from "@senly/ui/react/toast";
import { getRouteApi } from "@tanstack/react-router";
import { KeyRound, Power, Send } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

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
import type { SkeletonLayout } from "../../components/detail-page";
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import { RelatedPagedTable } from "../../components/related-table";
import { TimeCell } from "../../components/time-cell";
import type { ActivityRow } from "../../lib/detail-activity";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import { formatDate } from "../../lib/domain-format";
import { deliveryStatusLabel, sentenceCase } from "../../lib/domain-labels";
import {
	useEnableWebhookEndpoint,
	useSendWebhookEndpointTest,
	useWebhookEndpoint,
} from "../../lib/queries";
import { useNow } from "../../lib/use-now";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import {
	EndpointStatusBadge,
	RotateSecretDialog,
	SigningSecretValue,
} from "./endpoint";
import {
	DELIVERY_FILTER_LABELS,
	ENDPOINT_DELIVERY_TABLE_COLUMNS,
} from "./related-columns";
import { hostOf, initialWebhooksSearch } from "./search";

const route = getRouteApi("/webhooks/$id");

const TABLE = "webhook_endpoints";

const SKELETON: SkeletonLayout = {
	aside: [
		{ kind: "fields", title: "Details", count: 8 },
		{ kind: "fields", title: "Metadata", count: 2 },
	],
	main: [{ kind: "table", title: "Deliveries", rows: 5 }],
};

export const WebhookEndpointDetailPage = (): ReactElement => {
	const { id } = route.useParams();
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
		loaded === undefined || handshake.readOnly ? null : "Rotate secret…";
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
					description: hostOf(updated.url),
				});
			},
		});
	};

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
				notFound="unknown_webhook_endpoint"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}
	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const { endpoint } = detail.data;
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

	const disabledText = {
		gone: `${host} answered 410 Gone`,
		failing: `Deliveries kept failing${endpoint.failingSince === null ? "" : ` since ${formatDate(endpoint.failingSince)}`}`,
		manual: "Disabled manually",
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
		<DetailPage
			title={host}
			section="Webhooks"
			header={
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
											icon: (
												<Power aria-hidden="true" data-icon="inline-start" />
											),
											disabledReason: readOnly,
											pending: enable.isPending,
											onSelect: enableEndpoint,
										}
							}
							secondary={[
								{
									id: "secret",
									label: "Rotate secret…",
									icon: (
										<KeyRound aria-hidden="true" data-icon="inline-start" />
									),
									disabledReason: readOnly,
									onSelect: () => setRotating(true),
								},
								{
									id: "send-test",
									label: "Send test event",
									icon: <Send aria-hidden="true" data-icon="inline-start" />,
									disabledReason:
										readOnly ??
										(endpoint.isActive ? null : "Endpoint is disabled"),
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
			}
			attention={
				!endpoint.isActive ? (
					<AttentionBanner title="This endpoint is disabled">
						{disabledText[endpoint.disabledReason ?? "manual"]}
					</AttentionBanner>
				) : throttledUntil === null ? (
					endpoint.failingSince === null ? null : (
						<AttentionBanner tone="warning" title="This endpoint is failing">
							Deliveries to {host} have failed since{" "}
							{formatDate(endpoint.failingSince)}
						</AttentionBanner>
					)
				) : (
					<AttentionBanner tone="warning" title="This endpoint is throttled">
						Throttled until <TimeCell iso={throttledUntil} />
					</AttentionBanner>
				)
			}
			aside={
				<>
					<KeyFacts
						facts={[
							{ label: "URL", value: endpoint.url, mono: true },
							{ label: "Description", value: endpoint.description },
							{
								label: "Event shape",
								value: sentenceCase(endpoint.eventShape),
							},
							{ label: "API version", value: endpoint.apiVersion, mono: true },
							{
								label: "Signing secret",
								value: (
									<SigningSecretValue client={client} endpoint={endpoint} />
								),
							},
							{
								label: "Previous secret expires",
								value: timeValue(previousSecretExpires),
								hideWhenNull: true,
							},
							{
								label: "Enabled events",
								value:
									endpoint.enabledEvents.length === 0 ? (
										"None"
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

					<MetadataCard metadata={endpoint.metadata} />
				</>
			}
			main={
				<>
					<RelatedPagedTable
						relation="webhooks.deliveries"
						parentId={endpoint.id}
						title="Deliveries"
						noun="deliveries"
						columns={ENDPOINT_DELIVERY_TABLE_COLUMNS}
						filterLabels={DELIVERY_FILTER_LABELS}
					/>

					<ActivityCard rows={activity} record="endpoint" />

					<RawDataCard record={endpoint} table={TABLE} id={endpoint.id} />

					<RotateSecretDialog
						client={client}
						endpoint={endpoint}
						open={rotating}
						onOpenChange={setRotating}
					/>
				</>
			}
		/>
	);
};

import {
	AlertDialog,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@senly/ui/react/alert-dialog";
import { Button } from "@senly/ui/react/button";
import { Card } from "@senly/ui/react/card";
import { useCopy } from "@senly/ui/react/copy-button";
import { toast } from "@senly/ui/react/toast";
import type { UseMutationResult } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { RotateCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement, RefObject } from "react";

import type { DeliverySummary } from "../../../../src/lanes/domain/contract";
import { DeliveryStatusBadge } from "../../components/delivery-columns";
import { DetailActions } from "../../components/detail-actions";
import type { DetailAction } from "../../components/detail-actions";
import { timeValue } from "../../components/detail-fields";
import {
	ActivityCard,
	AttentionBanner,
	KeyFacts,
	RawDataCard,
} from "../../components/detail-layout";
import {
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
	DetailStamp,
} from "../../components/detail-page";
import type { SkeletonLayout } from "../../components/detail-page";
import type { DomainColumn } from "../../components/domain-columns";
import { JsonCard } from "../../components/json-card";
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import { RelatedCard } from "../../components/related-cards";
import { eventActivityRow } from "../../lib/detail-activity";
import type { ActivityRow } from "../../lib/detail-activity";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import { DETAIL_LABELS } from "../../lib/detail-vocabulary";
import {
	DELIVERY_STATUS_TONES,
	formatDate,
	formatDateTime,
	formatDuration,
	shortId,
	toneOf,
} from "../../lib/domain-format";
import {
	DELIVERY_TRIGGER_LABELS,
	deliveryStatusLabel,
} from "../../lib/domain-labels";
import { useDelivery, useRetryDelivery } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import { hostOf, initialWebhooksSearch } from "../webhooks/search";
import { deliveryCurl, deliveryFailure } from "./format";
import { canRetryDelivery, RETRY_WARNING } from "./retry";

const route = getRouteApi("/webhook-deliveries/$id");

const COUNT = new Intl.NumberFormat("en-US");

const TABLE = "webhook_deliveries";

const SKELETON: SkeletonLayout = {
	aside: [{ kind: "fields", title: "Details", count: 8 }],
	main: [
		{ kind: "table", title: "Request headers", rows: 4 },
		{ kind: "table", title: "Activity", rows: 3 },
		{ kind: "json", title: "Payload" },
		{ kind: "json", title: "Raw data" },
	],
};

type HeaderRow = { id: string; name: string; value: string };

const HEADER_COLUMNS: ReadonlyArray<DomainColumn<HeaderRow>> = [
	{
		id: "name",
		header: "Header",
		kind: "id",
		priority: 1,
		className: "webhook-delivery__header-name",
		cell: (row) => <span translate="no">{row.name}</span>,
	},
	{
		id: "value",
		header: "Value",
		kind: "id",
		priority: 1,
		className: "webhook-delivery__header-value",
		cell: (row) => <span translate="no">{row.value}</span>,
	},
];

const RetryDeliveryDialog = ({
	deliveryId,
	retry,
	landing,
	open,
	onOpenChange,
}: {
	deliveryId: string;
	retry: UseMutationResult<DeliverySummary, Error, string>;
	landing: RefObject<HTMLElement | null>;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const moved = useRef(false);

	useEffect(() => {
		if (open) moved.current = false;
	}, [open]);

	const submit = (): void => {
		retry.mutate(deliveryId, {
			onSuccess: (summary) => {
				const status = `Status ${deliveryStatusLabel(summary.status)}`;
				toast.success({
					title: "Delivery retried",
					description:
						summary.nextRetryAt === null
							? status
							: `${status} · next retry ${formatDateTime(summary.nextRetryAt)}`,
				});
				moved.current = true;
				onOpenChange(false);
			},
		});
	};

	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent
				className="domain-write"
				finalFocus={() => (moved.current ? landing.current : true)}
			>
				<AlertDialogHeader>
					<AlertDialogTitle>Retry this delivery?</AlertDialogTitle>
					<AlertDialogDescription>{RETRY_WARNING}</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</AlertDialogClose>
					<Button
						variant="default"
						size="sm"
						pending={retry.isPending}
						onClick={submit}
					>
						Retry delivery
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};

export const WebhookDeliveryDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const detail = useDelivery(client, id);
	const retry = useRetryDelivery(client);
	const [retrying, setRetrying] = useState(false);
	const heading = useRef<HTMLHeadingElement>(null);
	const copy = useCopy();

	const status = detail.data?.delivery.status;
	const paletteRetry =
		status !== undefined &&
		canRetryDelivery(status) &&
		detail.data?.delivery.payloadRedactedAt === null &&
		!handshake.readOnly &&
		!retry.isPending;
	const actions = useMemo<StudioAction[]>(
		() =>
			paletteRetry
				? [
						{
							id: "delivery.retry",
							label: "Retry delivery…",
							group: "This page",
							keywords: ["resend", "redeliver", "requeue"],
							run: () => setRetrying(true),
						},
					]
				: [],
		[paletteRetry],
	);
	useRegisterActions(actions);
	useOpenInDatabaseAction({
		table: TABLE,
		id,
		enabled: detail.error === null && detail.data !== undefined,
	});

	const back = (
		<DetailBackLink
			to="/webhooks"
			search={{ ...initialWebhooksSearch, view: "deliveries" }}
		>
			Webhook deliveries
		</DetailBackLink>
	);

	if (detail.error !== null) {
		return (
			<DetailError
				back={back}
				section="Webhook deliveries"
				notFound="unknown_webhook_delivery"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}
	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const { delivery, event, endpoint } = detail.data;
	const title = delivery.eventType ?? "Webhook delivery";
	const host = hostOf(delivery.url);
	const removedNote =
		delivery.payloadRedactedAt === null
			? null
			: `Payload removed on ${formatDate(delivery.payloadRedactedAt)}`;
	const retryBlocked = handshake.readOnly ? READ_ONLY_REASON : removedNote;
	const headers = Object.entries(delivery.headers).map(([name, value]) => ({
		id: name,
		name,
		value,
	}));
	const failure = deliveryFailure({
		status: delivery.status,
		statusCode: delivery.statusCode,
		error: delivery.error,
		host,
	});
	const statusLabel = deliveryStatusLabel(delivery.status);
	const statusTone = toneOf(DELIVERY_STATUS_TONES, delivery.status);
	const activity: ActivityRow[] = [
		...(event === null
			? []
			: [
					{
						...eventActivityRow(event, "event"),
						title: `${event.type} created`,
					},
				]),
		{
			id: `${delivery.id}:queued`,
			kind: "delivery",
			at: delivery.createdAt,
			title: `Queued for ${host}`,
			detail: DELIVERY_TRIGGER_LABELS[delivery.trigger],
		},
		...(delivery.attempts > 0
			? [
					{
						id: `${delivery.id}:attempt`,
						kind: "delivery" as const,
						at: delivery.updatedAt,
						title: `Attempt ${delivery.attempts}`,
						detail:
							delivery.statusCode === null
								? "No response"
								: `HTTP ${delivery.statusCode} in ${formatDuration(delivery.responseTimeMs)}`,
						status: { label: statusLabel, tone: statusTone },
					},
				]
			: []),
		...(delivery.deliveredAt === null
			? []
			: [
					{
						id: `${delivery.id}:delivered`,
						kind: "delivery" as const,
						at: delivery.deliveredAt,
						title: `Delivered to ${host}`,
					},
				]),
	];
	const retryAction: DetailAction | undefined = canRetryDelivery(
		delivery.status,
	)
		? {
				id: "retry",
				label: "Retry delivery",
				icon: <RotateCw aria-hidden="true" data-icon="inline-start" />,
				disabledReason: retryBlocked,
				pending: retry.isPending,
				onSelect: () => setRetrying(true),
			}
		: undefined;

	return (
		<DetailPage
			title={title}
			section="Webhook deliveries"
			header={
				<DetailHeader
					back={back}
					headingRef={heading}
					recordType="Webhook delivery"
					title={title}
					status={<DeliveryStatusBadge status={delivery.status} />}
					meta={[
						delivery.statusCode === null ? null : (
							<DetailStamp key="code">
								<span translate="no">{`HTTP ${delivery.statusCode}`}</span>
							</DetailStamp>
						),
					]}
					createdAt={delivery.createdAt}
					updatedAt={delivery.updatedAt}
					id={delivery.id}
					idSubject="delivery ID"
					actions={
						<DetailActions
							menuLabel="More delivery actions"
							primary={failure === null ? undefined : retryAction}
							secondary={
								failure === null && retryAction !== undefined
									? [retryAction]
									: []
							}
							menu={[
								{
									id: "curl",
									label: "Copy as cURL",
									disabledReason: removedNote,
									onSelect: () =>
										copy({
											text: deliveryCurl({
												url: delivery.url,
												headers: delivery.headers,
												payload: delivery.payload,
											}),
											subject: "cURL command",
										}),
								},
								openInDatabaseMenuItem({ table: TABLE, id: delivery.id }),
							]}
						/>
					}
				/>
			}
			attention={
				failure === null ? null : (
					<AttentionBanner title={failure.title}>
						{failure.reason}
					</AttentionBanner>
				)
			}
			aside={
				<>
					<KeyFacts
						facts={[
							{
								label: "Event",
								mono: true,
								title: delivery.eventId,
								value:
									event === null ? (
										(delivery.eventType ?? shortId(delivery.eventId))
									) : (
										<Link
											to="/events/$id"
											params={{ id: event.id }}
											className="domain-field__link"
										>
											{delivery.eventType ?? shortId(delivery.eventId)}
										</Link>
									),
							},
							{
								label: "Endpoint",
								title: delivery.endpointId,
								value:
									endpoint === null ? (
										host
									) : (
										<Link
											to="/webhooks/$id"
											params={{ id: endpoint.id }}
											className="domain-field__link"
										>
											{host}
										</Link>
									),
							},
							{
								label: "Triggered by",
								value: DELIVERY_TRIGGER_LABELS[delivery.trigger],
							},
							{ label: "Attempts", value: COUNT.format(delivery.attempts) },
							{
								label: "Duration",
								value: formatDuration(delivery.responseTimeMs),
							},
							{
								label: "Next retry",
								value: timeValue(delivery.nextRetryAt),
								hideWhenNull: true,
							},
							{
								label: "Delivered",
								value: timeValue(delivery.deliveredAt),
								hideWhenNull: true,
							},
							{ label: "URL", value: delivery.url, mono: true },
							{
								label: DETAIL_LABELS.error,
								value: delivery.error,
								hideWhenNull: true,
							},
						]}
					/>
				</>
			}
			main={
				<>
					<RelatedCard
						title="Request headers"
						columns={HEADER_COLUMNS}
						rows={headers}
						empty="No headers recorded."
					/>

					<ActivityCard rows={activity} record="delivery" />

					{removedNote === null ? (
						<JsonCard
							title={DETAIL_LABELS.payload}
							sections={[
								{ label: "Request payload", value: delivery.payload },
								{ label: "Response body", value: delivery.responseBody },
							]}
						/>
					) : (
						<Card className="domain-card">
							<h2 className="domain-card__title">{DETAIL_LABELS.payload}</h2>
							<p className="domain-panel__empty">{removedNote}</p>
						</Card>
					)}

					<RawDataCard
						record={{
							...delivery,
							payload: undefined,
							responseBody: undefined,
						}}
						table={TABLE}
						id={delivery.id}
					/>

					<RetryDeliveryDialog
						deliveryId={delivery.id}
						retry={retry}
						landing={heading}
						open={retrying}
						onOpenChange={setRetrying}
					/>
				</>
			}
		/>
	);
};

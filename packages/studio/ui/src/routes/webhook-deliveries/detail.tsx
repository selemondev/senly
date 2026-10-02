import {
	AlertDialog,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@senly/ui/alert-dialog";
import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { toast } from "@senly/ui/toast";
import type { UseMutationResult } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { RotateCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement, RefObject } from "react";

import type { DeliverySummary } from "../../../../src/lanes/domain/contract";
import {
	DeliveryStatusBadge,
	responseCodeTone,
} from "../../components/delivery-columns";
import { DetailActions } from "../../components/detail-actions";
import {
	CreatedStamp,
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
	DetailStamp,
} from "../../components/detail-page";
import type { SkeletonCard } from "../../components/detail-page";
import { Field, FieldGrid, timeValue } from "../../components/detail-fields";
import type { DomainColumn } from "../../components/domain-columns";
import { JsonCard } from "../../components/json-card";
import { RelatedCard } from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import {
	formatDateTime,
	formatDuration,
	shortId,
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

const route = getRouteApi("/webhook-deliveries/$id");

/** The one sentence a reader must weigh before re-queueing a delivery. */
const RETRY_WARNING =
	"Retry re-queues this delivery to the same endpoint. It does not cancel any pending automatic retry — the endpoint may receive this event more than once, and consumers are expected to deduplicate on the event's idempotency key.";

const COUNT = new Intl.NumberFormat("en-US");

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 8 },
	{ kind: "table", title: "Request headers", rows: 4 },
	{ kind: "json", title: "Raw data" },
];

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

/** Only a delivery that has given up or is waiting to try again has anything to retry. */
const isRetryable = (status: string): boolean =>
	status === "FAILED" || status === "RETRYING";

/**
 * Retry is not idempotent (the endpoint may see the event twice), so it goes
 * through a confirm the reader has to read.
 */
const RetryDeliveryDialog = ({
	deliveryId,
	retry,
	landing,
	open,
	onOpenChange,
}: {
	deliveryId: string;
	retry: UseMutationResult<DeliverySummary, Error, string>;
	/** Where focus lands once the retry moved the status: the button that opened it is gone. */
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
				toast({
					title: "Delivery re-queued",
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
						disabled={retry.isPending}
						onClick={submit}
					>
						{retry.isPending ? "Retrying…" : "Retry delivery"}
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

	const status = detail.data?.delivery.status;
	// Not idempotent, so no single key: the palette opens the same confirm.
	const paletteRetry =
		status !== undefined &&
		isRetryable(status) &&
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

	const back = (
		<DetailBackLink
			to="/webhooks"
			search={{ ...initialWebhooksSearch, view: "deliveries" }}
		>
			Deliveries
		</DetailBackLink>
	);

	if (detail.error !== null) {
		return (
			<DetailError
				back={back}
				section="Deliveries"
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
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;
	const headers = Object.entries(delivery.headers).map(([name, value]) => ({
		id: name,
		name,
		value,
	}));

	return (
		<DetailPage title={title} section="Deliveries">
			<DetailHeader
				back={back}
				headingRef={heading}
				title={title}
				status={<DeliveryStatusBadge status={delivery.status} />}
				meta={[
					delivery.statusCode === null ? null : (
						<StatusBadge
							key="code"
							tone={responseCodeTone(delivery.statusCode)}
						>
							{delivery.statusCode}
						</StatusBadge>
					),
					<DetailStamp key="to">to {host}</DetailStamp>,
					<CreatedStamp key="created" iso={delivery.createdAt} />,
					delivery.deliveredAt === null ? null : (
						<DetailStamp key="delivered">
							<TimeCell iso={delivery.deliveredAt} prefix="Delivered" />
						</DetailStamp>
					),
				]}
				id={delivery.id}
				idLabel="Copy delivery id"
				actions={
					<DetailActions
						menuLabel="More delivery actions"
						secondary={
							isRetryable(delivery.status)
								? [
										{
											id: "retry",
											label: "Retry delivery",
											icon: (
												<RotateCw
													size={14}
													aria-hidden="true"
													data-icon="inline-start"
												/>
											),
											disabledReason: readOnly,
											pending: retry.isPending,
											onSelect: () => setRetrying(true),
										},
									]
								: []
						}
					/>
				}
			/>
			<Card className="domain-card">
				<h2 className="domain-card__title">Details</h2>
				<FieldGrid>
					<Field label="Attempts" value={COUNT.format(delivery.attempts)} />
					<Field
						label="Trigger"
						value={DELIVERY_TRIGGER_LABELS[delivery.trigger]}
					/>
					<Field
						label="Duration"
						value={formatDuration(delivery.responseTimeMs)}
					/>
					<Field
						label="Next automatic retry"
						value={timeValue(delivery.nextRetryAt)}
						hideWhenNull
					/>
					<Field
						label="Delivered"
						value={timeValue(delivery.deliveredAt)}
						hideWhenNull
					/>
					<Field
						label="Event"
						mono
						title={delivery.eventId}
						value={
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
							)
						}
					/>
					<Field
						label="Endpoint"
						title={delivery.endpointId}
						value={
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
							)
						}
					/>
					<Field label="URL" value={delivery.url} span="full" mono />
					<Field
						label="Error"
						value={delivery.error}
						span="full"
						hideWhenNull
					/>
				</FieldGrid>
			</Card>
			<RelatedCard
				title="Request headers"
				columns={HEADER_COLUMNS}
				rows={headers}
				empty="No headers were recorded for this delivery."
			/>
			<JsonCard
				title="Raw data"
				sections={[
					{ label: "Payload", value: delivery.payload },
					{ label: "Response body", value: delivery.responseBody },
				]}
			/>
			<RetryDeliveryDialog
				deliveryId={delivery.id}
				retry={retry}
				landing={heading}
				open={retrying}
				onOpenChange={setRetrying}
			/>
		</DetailPage>
	);
};

import {
	AlertDialog,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@senly/ui/alert-dialog";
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
import { toast } from "@senly/ui/toast";
import { getRouteApi, Link } from "@tanstack/react-router";
import { ArrowLeft, RotateCw } from "lucide-react";
import { useMemo, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import { JsonCode } from "../../components/json-code";
import { formatDateTime, orDash, statusTone } from "../../lib/domain-format";
import { useDelivery, useRetryDelivery } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import { IdChip } from "../customers/copy";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { initialWebhooksSearch } from "../webhooks/search";

const route = getRouteApi("/webhook-deliveries/$id");

/** The one sentence a reader must weigh before re-queueing a delivery. */
const RETRY_WARNING =
	"Retry re-queues this delivery to the same endpoint. It does not cancel any pending automatic retry — the endpoint may receive this event more than once, and consumers are expected to deduplicate on the event's idempotency key.";

/**
 * A labelled field in a facts card; `—` when the value is absent. An `id`
 * field is an identifier: mono, one line, cut with an ellipsis and whole in
 * its title.
 */
const Field = ({
	label,
	id,
	children,
}: {
	label: string;
	id?: string | null;
	children: ReactNode;
}): ReactElement => {
	const isId = (id ?? "") !== "";
	return (
		<div className="domain-field">
			<span className="domain-field__label">{label}</span>
			<span
				className={
					isId
						? "domain-field__value domain-field__value--mono domain-field__value--truncate"
						: "domain-field__value"
				}
				title={isId ? (id ?? undefined) : undefined}
				translate={isId ? "no" : undefined}
			>
				{children}
			</span>
		</div>
	);
};

/**
 * Retry is the one write this screen carries, and it is not idempotent — the
 * endpoint may see the event twice — so it goes through a confirm the reader
 * has to read, and the button carries its own read-only refusal in the label
 * a screen reader finds rather than only in a tooltip.
 */
const RetryDeliveryButton = ({
	deliveryId,
	readOnly,
}: {
	deliveryId: string;
	readOnly: boolean;
}): ReactElement => {
	const client = useDomainClient();
	const retry = useRetryDelivery(client);
	const [open, setOpen] = useState(false);
	// Not idempotent, so no single key: the palette opens the same confirm.
	const retryable = !readOnly && !retry.isPending;
	const actions = useMemo<StudioAction[]>(
		() =>
			retryable
				? [
						{
							id: "delivery.retry",
							label: "Retry delivery…",
							group: "This page",
							keywords: ["resend", "redeliver", "requeue"],
							run: () => setOpen(true),
						},
					]
				: [],
		[retryable],
	);
	useRegisterActions(actions);

	const submit = (): void => {
		retry.mutate(deliveryId, {
			onSuccess: (summary) => {
				toast({
					title: "Delivery re-queued",
					description:
						summary.nextRetryAt === null
							? `Status ${summary.status}`
							: `Status ${summary.status} · next retry ${formatDateTime(summary.nextRetryAt)}`,
				});
				setOpen(false);
			},
		});
	};

	return (
		<>
			<Button
				variant="outline"
				size="sm"
				disabled={readOnly || retry.isPending}
				aria-label={
					readOnly
						? "Retry delivery — unavailable, this connector is read-only"
						: undefined
				}
				onClick={() => setOpen(true)}
			>
				<RotateCw size={14} aria-hidden="true" data-icon="inline-start" />
				Retry delivery
			</Button>
			<AlertDialog open={open} onOpenChange={setOpen}>
				<AlertDialogContent className="domain-write">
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
		</>
	);
};

export const WebhookDeliveryDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const detail = useDelivery(client, id);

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
					const { delivery, event, endpoint } = detail.data;
					const headers = Object.entries(delivery.headers);
					return (
						<>
							<h1 className="studio-visually-hidden">
								Webhook delivery {delivery.id}
							</h1>
							<div className="domain-detail__title">
								<Badge
									variant="secondary"
									className="domain-status"
									data-tone={statusTone(delivery.status)}
								>
									{delivery.status}
								</Badge>
								<IdChip id={delivery.id} label="Copy delivery id" />
								<div className="domain-detail__actions">
									<RetryDeliveryButton
										deliveryId={delivery.id}
										readOnly={handshake.readOnly}
									/>
								</div>
							</div>

							<Card className="domain-card">
								<h2 className="domain-card__title">Attempt</h2>
								<div className="domain-fields">
									<Field label="Attempts">{delivery.attempts}</Field>
									<Field label="Next automatic retry">
										{delivery.nextRetryAt === null
											? "—"
											: formatDateTime(delivery.nextRetryAt)}
									</Field>
									<Field label="Last status code">
										{delivery.statusCode === null ? "—" : delivery.statusCode}
									</Field>
									<Field label="Response time">
										{delivery.responseTimeMs === null
											? "—"
											: `${delivery.responseTimeMs} ms`}
									</Field>
									<Field label="Trigger">{delivery.trigger}</Field>
									<Field label="Event" id={delivery.eventId}>
										{event === null ? (
											orDash(delivery.eventId)
										) : (
											<Link
												to="/events/$id"
												params={{ id: event.id }}
												className="domain-field__link"
											>
												{event.id}
											</Link>
										)}
									</Field>
									<Field label="Endpoint" id={delivery.endpointId}>
										{endpoint === null ? (
											orDash(delivery.endpointId)
										) : (
											<Link
												to="/webhooks/$id"
												params={{ id: endpoint.id }}
												className="domain-field__link"
											>
												{endpoint.id}
											</Link>
										)}
									</Field>
								</div>
								<Field label="Error">{orDash(delivery.error)}</Field>
								<div className="domain-card__json">
									<h3 className="domain-card__subtitle">Response body</h3>
									{delivery.responseBody === null ? (
										<span className="domain-field__value">—</span>
									) : (
										<JsonCode value={delivery.responseBody} />
									)}
								</div>
							</Card>

							<Card className="domain-card">
								<h2 className="domain-card__title">Payload</h2>
								<div className="domain-card__json">
									<JsonCode value={JSON.stringify(delivery.payload, null, 2)} />
								</div>
							</Card>

							<Card className="domain-card">
								<h2 className="domain-card__title">Headers</h2>
								{headers.length === 0 ? (
									<p className="domain-panel__empty">
										No headers were recorded for this delivery.
									</p>
								) : (
									<Table className="domain-related-table">
										<TableHeader>
											<TableRow>
												<TableHead>Header</TableHead>
												<TableHead>Value</TableHead>
											</TableRow>
										</TableHeader>
										<TableBody>
											{headers.map(([name, value]) => (
												<TableRow key={name}>
													<TableCell className="domain-cell--muted webhook-delivery__header-name">
														{name}
													</TableCell>
													<TableCell className="domain-field__value--mono webhook-delivery__header-value">
														{value}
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

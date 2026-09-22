import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import { Skeleton } from "@senly/ui/skeleton";
import { Link } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import { DOMAIN_LIST_LIMIT_MAX } from "../../../../src/lanes/domain/contract";
import type { DeliverySummary } from "../../../../src/lanes/domain/contract";
import { formatDateTime, orDash, statusTone } from "../../lib/domain-format";
import type { StatusTone } from "../../lib/domain-format";
import { useDeliveryList, useEventTail } from "../../lib/queries";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { LIVE_STATE_LABEL } from "../events/live-state";
import { hostOf } from "./search";

/** The queue is a rolling 24h window over every endpoint's deliveries. */
const WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * A burst of runtime frames should cost one refetch, not one per frame: a
 * new frame restarts this timer, so the query fires once the bus goes quiet.
 */
const TAIL_DEBOUNCE_MS = 800;

const SKELETON_ROWS = 8;

/** The runtime bus carries the whole instance's events; the queue wants all. */
const ALL_EVENTS = {} as const;

/**
 * The row's columns, in the order a reader scans a delivery. The last is the
 * success timestamp: the worker stamps `deliveredAt` only on a 2xx, so a
 * pending, retrying, or failed row honestly reads `—` there.
 */
const HEADERS = [
	"Code",
	"Status",
	"Event",
	"Endpoint",
	"Attempts",
	"Delivered",
];

/**
 * The response code's tone: a 2xx is the delivery landing, a 4xx/5xx is the
 * endpoint rejecting or failing, and a delivery that never got a response
 * (queued, still retrying) has no code to colour.
 */
export const responseCodeTone = (code: number | null): StatusTone => {
	if (code === null) return "neutral";
	if (code >= 200 && code < 300) return "positive";
	if (code >= 400 && code < 600) return "negative";
	return "neutral";
};

/**
 * Cut one fetched page down to the rows inside the window. `capped` is the
 * "there is more than fits" signal: it is true only when every fetched row
 * was recent enough to keep AND the page came back full — proof the window
 * holds more deliveries than one page carries. A page that lost even one row
 * to age is not capped: its oldest kept row is the window's real edge.
 */
export const cutToWindow = (
	rows: DeliverySummary[],
	now: number,
	ms: number,
): { rows: DeliverySummary[]; capped: boolean } => {
	const floor = now - ms;
	const kept = rows.filter((row) => Date.parse(row.createdAt) >= floor);
	const capped =
		kept.length === rows.length && rows.length >= DOMAIN_LIST_LIMIT_MAX;
	return { rows: kept, capped };
};

/** One delivery, linking to its own detail. */
const QueueRow = ({ row }: { row: DeliverySummary }): ReactElement => (
	<Link
		to="/webhook-deliveries/$id"
		params={{ id: row.id }}
		className="webhook-queue__row webhook-queue__row--link"
		aria-label={`Open webhook delivery ${row.id}`}
	>
		<span className="webhook-queue__cell">
			<Badge
				variant="secondary"
				className="domain-status"
				data-tone={responseCodeTone(row.statusCode)}
			>
				{row.statusCode === null ? "—" : row.statusCode}
			</Badge>
		</span>
		<span className="webhook-queue__cell">
			<Badge
				variant="secondary"
				className="domain-status"
				data-tone={statusTone(row.status)}
			>
				{row.status}
			</Badge>
		</span>
		<span className="webhook-queue__cell webhook-queue__cell--type">
			{orDash(row.eventType)}
		</span>
		<span
			className="webhook-queue__cell webhook-queue__cell--host"
			title={row.url}
		>
			{hostOf(row.url)}
		</span>
		<span className="webhook-queue__cell webhook-queue__cell--num">
			{row.attempts}
		</span>
		<span
			className="webhook-queue__cell webhook-queue__cell--delivered"
			title={row.deliveredAt ?? undefined}
		>
			{formatDateTime(row.deliveredAt)}
		</span>
	</Link>
);

/**
 * The live delivery queue: one bounded page of recent deliveries across every
 * endpoint, cut to the last 24 hours and refreshed off the runtime-events
 * bus. It reads no endpoint filter — this is the whole instance's feed — and
 * debounce-refetches whenever the bus signals new activity rather than
 * polling. `active` is the tab being on screen; it gates the live tail, and
 * the reader can pause it too — a feed that moves on its own needs a stop.
 * `head` is the page's title and tabs, laid out in one row with the tools.
 */
export const WebhookQueue = ({
	active = true,
	head,
}: {
	active?: boolean;
	head: ReactNode;
}): ReactElement => {
	const client = useDomainClient();
	const list = useDeliveryList(client, { limit: DOMAIN_LIST_LIMIT_MAX });
	const [paused, setPaused] = useState(false);
	const live = active && !paused;
	const tail = useEventTail(ALL_EVENTS, live);

	// The window shifts with each fetch, so it is recomputed from the data
	// rather than on a wall-clock interval: a refetch is the only thing that
	// can add or age out a row here.
	const { rows, capped } = useMemo(
		() => cutToWindow(list.data?.data ?? [], Date.now(), WINDOW_MS),
		[list.data],
	);

	// A new frame is a new last element; keying the debounce on its identity
	// restarts the timer per frame and collapses a burst into one refetch.
	const latestFrame = tail.events[tail.events.length - 1];
	const refetch = list.refetch;
	useEffect(() => {
		if (!live || latestFrame === undefined) return;
		const timer = window.setTimeout(() => {
			void refetch();
		}, TAIL_DEBOUNCE_MS);
		return () => window.clearTimeout(timer);
	}, [latestFrame, live, refetch]);

	return (
		<>
			<div className="domain-list__head">
				{head}
				<div className="domain-list__tools">
					<Button
						variant="ghost"
						size="sm"
						aria-pressed={!paused}
						aria-label="Live queue"
						onClick={() => setPaused((on) => !on)}
					>
						<span
							className="domain-live"
							data-state={live ? tail.state : undefined}
						>
							<span className="domain-live__dot" aria-hidden="true" />
							Live
						</span>
					</Button>
					<span className="domain-detail__stamp" role="status">
						{live ? LIVE_STATE_LABEL[tail.state] : "Paused"}
					</span>
					<Button
						variant="ghost"
						size="icon-sm"
						className="domain-list__refresh"
						aria-label="Refresh"
						data-busy={list.isFetching}
						onClick={() => {
							void refetch();
						}}
					>
						<RefreshCw size={14} aria-hidden="true" />
					</Button>
				</div>
			</div>

			{list.error !== null ? (
				<DomainErrorPanel
					error={list.error}
					onRetry={() => {
						void refetch();
					}}
				/>
			) : (
				<>
					{capped ? (
						<p className="webhook-queue__capped">
							Showing the most recent 100 deliveries.
						</p>
					) : null}

					<div className="webhook-queue__rows" data-busy={list.isFetching}>
						<div className="webhook-queue__row webhook-queue__row--head">
							{HEADERS.map((header) => (
								<span key={header} className="webhook-queue__cell">
									{header}
								</span>
							))}
						</div>

						{list.isPending ? (
							Array.from({ length: SKELETON_ROWS }, (_, row) => (
								<div key={row} className="webhook-queue__row" aria-busy="true">
									{HEADERS.map((header) => (
										<span key={header} className="webhook-queue__cell">
											<Skeleton className="domain-line" />
										</span>
									))}
								</div>
							))
						) : rows.length === 0 ? (
							<div className="domain-empty">
								<p className="domain-empty__title">
									No webhook deliveries in the last 24 hours.
								</p>
								<p className="domain-empty__body">
									Deliveries appear here as your app emits events.
								</p>
							</div>
						) : (
							rows.map((row) => <QueueRow key={row.id} row={row} />)
						)}
					</div>
				</>
			)}
		</>
	);
};

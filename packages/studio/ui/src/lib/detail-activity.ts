import type { LinkProps } from "@tanstack/react-router";

import type { StatusTone } from "./domain-format";

export type ActivityKind =
	| "timeline"
	| "request"
	| "callback"
	| "job"
	| "event"
	| "delivery";

export const ACTIVITY_KINDS: ReadonlyArray<ActivityKind> = [
	"timeline",
	"request",
	"callback",
	"job",
	"event",
	"delivery",
];

export const ACTIVITY_KIND_LABELS: Record<ActivityKind, string> = {
	timeline: "Timeline",
	request: "Provider request",
	callback: "Callback",
	job: "Job",
	event: "Event",
	delivery: "Webhook delivery",
};

export const ACTIVITY_FILTER_LABELS: Record<ActivityKind, string> = {
	timeline: "Timeline",
	request: "Provider requests",
	callback: "Callbacks",
	job: "Jobs",
	event: "Events",
	delivery: "Webhook deliveries",
};

export type ActivityStatus = {
	label: string;
	tone: StatusTone;
	title?: string | undefined;
};

export type ActivityRow = {
	id: string;
	kind: ActivityKind;
	at: string;
	title: string;
	detail?: string | null | undefined;
	status?: ActivityStatus | null | undefined;
	link?: LinkProps | null | undefined;
	testClock?: { id: string; name?: string | null | undefined } | null;
};

export type ActivityEntry = ActivityRow & { key: string };

export type ActivityFilter = "all" | ActivityKind;

export type ActivityFilterOption = {
	value: ActivityFilter;
	label: string;
	count: number;
};

const kindOrder = (kind: ActivityKind): number => ACTIVITY_KINDS.indexOf(kind);

const instant = (iso: string): number => {
	const time = Date.parse(iso);
	return Number.isNaN(time) ? 0 : time;
};

export const mergeActivity = (
	rows: ReadonlyArray<ActivityRow>,
): ActivityEntry[] => {
	const seen = new Set<string>();
	const entries: ActivityEntry[] = [];
	for (const row of rows) {
		const key = `${row.kind}:${row.id}`;
		if (seen.has(key)) continue;
		seen.add(key);
		entries.push({ ...row, key });
	}
	return entries.sort(
		(a, b) =>
			instant(b.at) - instant(a.at) ||
			kindOrder(a.kind) - kindOrder(b.kind) ||
			a.id.localeCompare(b.id),
	);
};

export const filterActivity = (
	entries: ReadonlyArray<ActivityEntry>,
	filter: ActivityFilter,
): ActivityEntry[] =>
	filter === "all" ? [...entries] : entries.filter((e) => e.kind === filter);

export const activityFilterOptions = (
	entries: ReadonlyArray<ActivityEntry>,
): ActivityFilterOption[] => {
	const kinds = ACTIVITY_KINDS.flatMap((kind) => {
		const count = entries.filter((entry) => entry.kind === kind).length;
		return count === 0
			? []
			: [{ value: kind, label: ACTIVITY_FILTER_LABELS[kind], count }];
	});
	if (kinds.length < 2) return [];
	return [{ value: "all", label: "All", count: entries.length }, ...kinds];
};

export const activityEmptyText = (
	record: string,
	filter: ActivityFilter,
): string =>
	filter === "all"
		? `Nothing has happened to this ${record} yet. Events, callbacks, jobs and webhook deliveries appear here as they occur.`
		: `No ${ACTIVITY_FILTER_LABELS[filter].toLowerCase()} for this ${record} yet.`;

export type EventActivitySource = {
	id: string;
	type: string;
	createdAt: string;
	deliveryCount: number;
	failedDeliveries: number;
};

export const eventActivityRow = (
	event: EventActivitySource,
	kind: "timeline" | "event" = "timeline",
): ActivityRow => ({
	id: event.id,
	kind,
	at: event.createdAt,
	title: event.type,
	detail:
		event.deliveryCount === 0
			? null
			: event.failedDeliveries > 0
				? `${event.failedDeliveries} of ${event.deliveryCount} deliveries failed`
				: `${event.deliveryCount} ${event.deliveryCount === 1 ? "delivery" : "deliveries"}`,
	status:
		event.failedDeliveries > 0
			? { label: "Delivery failed", tone: "negative" }
			: null,
	link: { to: "/events/$id", params: { id: event.id } },
});

export type DeliveryActivitySource = {
	id: string;
	eventType: string | null;
	eventId: string;
	url: string;
	status: string;
	statusCode: number | null;
	createdAt: string;
};

export const deliveryActivityRow = (
	delivery: DeliveryActivitySource,
	status: ActivityStatus,
): ActivityRow => ({
	id: delivery.id,
	kind: "delivery",
	at: delivery.createdAt,
	title: delivery.eventType ?? delivery.eventId,
	detail:
		delivery.statusCode === null
			? delivery.url
			: `${delivery.statusCode} from ${delivery.url}`,
	status,
	link: { to: "/webhook-deliveries/$id", params: { id: delivery.id } },
});

export type CallbackActivitySource = {
	id: string;
	createdAt: string;
	resultCode: string | null;
	providerReference: string | null;
};

export const callbackActivityRow = (
	callback: CallbackActivitySource,
	title: string,
	status: ActivityStatus,
): ActivityRow => ({
	id: callback.id,
	kind: "callback",
	at: callback.createdAt,
	title,
	detail:
		callback.resultCode === null
			? callback.providerReference
			: `Result code ${callback.resultCode}`,
	status,
	link: { to: "/callbacks/$id", params: { id: callback.id } },
});

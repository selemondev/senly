import * as z from "zod";

import {
	DOMAIN_LIST_LIMIT_DEFAULT,
	deliveryStatusSchema,
	webhookDeliveryIdSchema,
	webhookEndpointIdSchema,
} from "../../../../src/lanes/domain/contract";
import type {
	DeliveryListQueryInput,
	WebhookEndpointListQueryInput,
} from "../../../../src/lanes/domain/contract";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

/**
 * The active filter crosses the URL as a string ("true"/"false") but arrives
 * as a boolean when a `navigate` carries the prior state forward — accept
 * both, and heal any other value to no filter.
 */
export const toActive = (value: unknown): boolean | undefined => {
	if (value === true || value === "true") return true;
	if (value === false || value === "false") return false;
	return undefined;
};

/**
 * The webhooks page keeps its whole state in the URL, so a shared link or a
 * reload reproduces the exact page; the paging model is `lib/cursor-pager.ts`'s.
 */
export const webhooksSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	/** Enabled/disabled filter on the endpoints view. */
	active: z.preprocess(toActive, z.boolean().optional()).catch(undefined),
	/** Which view is on screen. The retired `queue` view became `deliveries`. */
	view: z
		.preprocess(
			(value) => (value === "queue" ? "deliveries" : value),
			z.enum(["endpoints", "deliveries"]),
		)
		.catch("endpoints"),
	/** Deliveries view: one delivery status. */
	status: deliveryStatusSchema.optional().catch(undefined),
	/** Deliveries view: one endpoint. */
	endpoint: webhookEndpointIdSchema.optional().catch(undefined),
	/** Deliveries view: "24h" keeps the last 24 hours. */
	window: z.enum(["24h"]).optional().catch(undefined),
});

export type WebhooksSearch = z.infer<typeof webhooksSearchSchema>;

/** The search a webhooks link starts from: the endpoints tab, newest page. */
export const initialWebhooksSearch: WebhooksSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
	view: "endpoints",
};

export const webhookEndpointQueryFromSearch = (
	search: WebhooksSearch,
): WebhookEndpointListQueryInput => {
	const query: WebhookEndpointListQueryInput = {
		limit: search.limit,
		startingAfter: search.starting_after,
		endingBefore: search.ending_before,
	};
	if (search.active !== undefined) query.active = search.active;
	return query;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The deliveries view's lane query. The window starts at the top of the
 * current minute, so the query (and its cache key) holds still for a minute
 * instead of changing on every render.
 */
export const deliveriesQueryFromSearch = (
	search: WebhooksSearch,
	now: Date,
): DeliveryListQueryInput => {
	const query: DeliveryListQueryInput = {
		limit: search.limit,
		startingAfter: search.starting_after,
		endingBefore: search.ending_before,
	};
	if (search.status !== undefined) query.status = search.status;
	if (search.endpoint !== undefined) query.endpointId = search.endpoint;
	if (search.window === "24h") {
		const minute = Math.floor(now.getTime() / 60_000) * 60_000;
		query.createdAfter = new Date(minute - DAY_MS).toISOString();
	}
	return query;
};

/**
 * An empty event list receives nothing: dispatch matches an endpoint by
 * containment, and there is no wildcard event type.
 */
export const listeningLabel = (count: number): string =>
	count === 0 ? "No events" : count === 1 ? "1 event" : `${count} events`;

/**
 * The endpoint's own url as a reader scans it: host and path, without the
 * scheme's noise. A url the SDK stored but the browser cannot parse stays
 * visible verbatim rather than vanishing.
 */
export const hostOf = (url: string): string => {
	try {
		const parsed = new URL(url);
		return `${parsed.host}${parsed.pathname}`;
	} catch {
		return url;
	}
};

/** The endpoint detail's Deliveries card pages 25 at a time. */
export const DELIVERIES_LIMIT = 25;

/**
 * The endpoint detail carries its Deliveries card's pager in its own search:
 * a single cursor and the direction it steps. The card is a secondary view,
 * not the page's subject, so it carries no page count and no range label.
 * Both fields self-heal: a hand-edited cursor that is not a delivery id
 * degrades to the newest page.
 */
export const endpointDeliveriesSearchSchema = z.object({
	deliveriesCursor: webhookDeliveryIdSchema.optional().catch(undefined),
	deliveriesDirection: z.enum(["newer", "older"]).optional().catch(undefined),
});

export type EndpointDeliveriesSearch = z.infer<
	typeof endpointDeliveriesSearchSchema
>;

/** The Deliveries card starts from the newest page, no cursor. */
export const initialEndpointDeliveriesSearch: EndpointDeliveriesSearch = {};

/**
 * Turn the endpoint detail's search into the deliveries query its card reads:
 * one endpoint, one page, and — when a cursor is set — the single boundary
 * its direction names, read as every list reads them (`lib/cursor-pager.ts`).
 * "older" is the next page (`starting_after` the last row on screen);
 * "newer" is the previous one (`ending_before` the first row).
 */
export const deliveryQueryFromEndpointSearch = (
	endpointId: string,
	search: EndpointDeliveriesSearch,
): DeliveryListQueryInput => {
	const query: DeliveryListQueryInput = {
		endpointId,
		limit: DELIVERIES_LIMIT,
	};
	if (search.deliveriesCursor !== undefined) {
		if (search.deliveriesDirection === "newer") {
			query.endingBefore = search.deliveriesCursor;
		} else {
			query.startingAfter = search.deliveriesCursor;
		}
	}
	return query;
};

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

/** The URL carries "true"/"false", but a `navigate` carrying prior state passes a boolean; anything else is no filter. */
export const toActive = (value: unknown): boolean | undefined => {
	if (value === true || value === "true") return true;
	if (value === false || value === "false") return false;
	return undefined;
};

/** Every field heals with `.catch`, so a hand-edited URL falls back to the endpoints view's newest page. */
export const webhooksSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	active: z.preprocess(toActive, z.boolean().optional()).catch(undefined),
	/** Old links to the retired `queue` view open `deliveries`. */
	view: z
		.preprocess(
			(value) => (value === "queue" ? "deliveries" : value),
			z.enum(["endpoints", "deliveries"]),
		)
		.catch("endpoints"),
	status: deliveryStatusSchema.optional().catch(undefined),
	endpoint: webhookEndpointIdSchema.optional().catch(undefined),
	window: z.enum(["24h"]).optional().catch(undefined),
});

export type WebhooksSearch = z.infer<typeof webhooksSearchSchema>;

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

/** The window starts at the top of the minute, so the query and its cache key hold still for a minute. */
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

/** Dispatch matches events by containment and has no wildcard, so an empty list receives nothing. */
export const listeningLabel = (count: number): string =>
	count === 0 ? "No events" : count === 1 ? "1 event" : `${count} events`;

/** A url the browser cannot parse stays visible verbatim rather than vanishing. */
export const hostOf = (url: string): string => {
	try {
		const parsed = new URL(url);
		return `${parsed.host}${parsed.pathname}`;
	} catch {
		return url;
	}
};

export const DELIVERIES_LIMIT = 25;

/** A secondary view, so it keeps one cursor and a direction with no page count; a bad cursor heals to the newest page. */
export const endpointDeliveriesSearchSchema = z.object({
	deliveriesCursor: webhookDeliveryIdSchema.optional().catch(undefined),
	deliveriesDirection: z.enum(["newer", "older"]).optional().catch(undefined),
});

export type EndpointDeliveriesSearch = z.infer<
	typeof endpointDeliveriesSearchSchema
>;

export const initialEndpointDeliveriesSearch: EndpointDeliveriesSearch = {};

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

import * as z from "zod";

import {
	DOMAIN_LIST_LIMIT_DEFAULT,
	DOMAIN_LIST_LIMIT_MAX,
	webhookDeliveryIdSchema,
} from "../../../../src/lanes/domain/contract";
import type {
	DeliveryListQueryInput,
	WebhookEndpointListQueryInput,
} from "../../../../src/lanes/domain/contract";
import { cursorSearchFields } from "../../lib/cursor-pager";

/**
 * The webhook-endpoints list keeps its whole state in the URL — page size,
 * the cursor on screen, which page that is, and the one filter (active). A
 * shared link reproduces the exact page; a reload does not throw the reader
 * to page one. The paging model is every list's: see `lib/cursor-pager.ts`.
 */
export const PAGE_SIZES = [25, 50, 100] as const;

/**
 * The active filter crosses the URL as a string ("true"/"false") but arrives
 * as a boolean when a `navigate` carries the prior state forward — accept
 * both, and heal any other value to no filter.
 */
const toActive = (value: unknown): boolean | undefined => {
	if (value === true || value === "true") return true;
	if (value === false || value === "false") return false;
	return undefined;
};

export const webhooksSearchSchema = z.object({
	limit: z.coerce
		.number()
		.int()
		.min(1)
		.max(DOMAIN_LIST_LIMIT_MAX)
		.catch(DOMAIN_LIST_LIMIT_DEFAULT),
	...cursorSearchFields,
	/** Enabled/disabled filter; an unknown value self-heals to no filter. */
	active: z.preprocess(toActive, z.boolean().optional()).catch(undefined),
	/**
	 * Which webhooks view is on screen — the endpoints table or the live
	 * delivery queue. A hand-edited or stale value self-heals to the table.
	 */
	view: z.enum(["endpoints", "queue"]).catch("endpoints"),
});

export type WebhooksSearch = z.infer<typeof webhooksSearchSchema>;

/** The search a webhooks link starts from: the endpoints tab, newest page. */
export const initialWebhooksSearch: WebhooksSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
	view: "endpoints",
};

/** Turn the validated search into the wire query the lane's list route reads. */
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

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

export const toActive = (value: unknown): boolean | undefined => {
	if (value === true || value === "true") return true;
	if (value === false || value === "false") return false;
	return undefined;
};

export const webhooksSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	active: z.preprocess(toActive, z.boolean().optional()).catch(undefined),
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

export const listeningLabel = (count: number): string =>
	count === 0 ? "No events" : count === 1 ? "1 event" : `${count} events`;

export const hostOf = (url: string): string => {
	try {
		const parsed = new URL(url);
		return `${parsed.host}${parsed.pathname}`;
	} catch {
		return url;
	}
};

export const DELIVERIES_LIMIT = 25;

export const endpointDeliveriesSearchSchema = z.object({
	deliveriesCursor: webhookDeliveryIdSchema.optional().catch(undefined),
	deliveriesDirection: z.enum(["newer", "older"]).optional().catch(undefined),
	deliveriesStatus: deliveryStatusSchema.optional().catch(undefined),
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
	if (search.deliveriesStatus !== undefined) {
		query.status = search.deliveriesStatus;
	}
	if (search.deliveriesCursor !== undefined) {
		if (search.deliveriesDirection === "newer") {
			query.endingBefore = search.deliveriesCursor;
		} else {
			query.startingAfter = search.deliveriesCursor;
		}
	}
	return query;
};

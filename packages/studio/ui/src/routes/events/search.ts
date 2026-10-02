import * as z from "zod";

import {
	checkoutSessionIdSchema,
	customerIdSchema,
	discountIdSchema,
	DOMAIN_LIST_LIMIT_DEFAULT,
	invoiceIdSchema,
	meterIdSchema,
	paymentIntentIdSchema,
	priceIdSchema,
	productIdSchema,
	subscriptionIdSchema,
	transactionIdSchema,
	webhookEndpointIdSchema,
} from "../../../../src/lanes/domain/contract";
import type { EventListQueryInput } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

/**
 * The events list keeps its whole state in the URL, so a shared link or a
 * reload reproduces the exact page. Every field self-heals with `.catch(...)`,
 * so a hand-edited URL degrades to the newest page; the paging model is
 * `lib/cursor-pager.ts`'s.
 */
export const eventsSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	/** The one term the list is filtered by: an exact event type. */
	type: z.string().optional().catch(undefined),
	/** Narrows to one object's events; the pair a linking page sets. */
	objectType: z.string().min(1).optional().catch(undefined),
	objectId: z.string().min(1).optional().catch(undefined),
});

export type EventsSearch = z.infer<typeof eventsSearchSchema>;

/** The search an events link starts from: newest page, no filter. */
export const initialEventsSearch: EventsSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
};

export const eventQueryFromSearch = (
	search: EventsSearch,
): EventListQueryInput => {
	const type = (search.type ?? "").trim();
	const query: EventListQueryInput = {
		limit: search.limit,
		startingAfter: search.starting_after,
		endingBefore: search.ending_before,
	};
	// An empty box is no filter: the lane's schema rejects `""`, and sending
	// it would turn a cleared box into an invalid_query.
	if (type !== "") query.type = type;
	if (search.objectType !== undefined) query.objectType = search.objectType;
	if (search.objectId !== undefined) query.objectId = search.objectId;
	return query;
};

const OBJECT_ROUTES = {
	customer: { prefix: "cus_", to: "/customers/$id", schema: customerIdSchema },
	subscription: {
		prefix: "sub_",
		to: "/subscriptions/$id",
		schema: subscriptionIdSchema,
	},
	invoice: { prefix: "in_", to: "/invoices/$id", schema: invoiceIdSchema },
	product: { prefix: "prod_", to: "/products/$id", schema: productIdSchema },
	price: { prefix: "price_", to: "/prices/$id", schema: priceIdSchema },
	discount: { prefix: "di_", to: "/discounts/$id", schema: discountIdSchema },
	payment_intent: {
		prefix: "pi_",
		to: "/payment-intents/$id",
		schema: paymentIntentIdSchema,
	},
	transaction: {
		prefix: "txn_",
		to: "/transactions/$id",
		schema: transactionIdSchema,
	},
	checkout_session: {
		prefix: "cs_",
		to: "/checkout-sessions/$id",
		schema: checkoutSessionIdSchema,
	},
	webhook_endpoint: {
		prefix: "we_",
		to: "/webhooks/$id",
		schema: webhookEndpointIdSchema,
	},
	meter: { prefix: "mtr_", to: "/meters/$id", schema: meterIdSchema },
} as const;

export type ObjectRouteTo =
	(typeof OBJECT_ROUTES)[keyof typeof OBJECT_ROUTES]["to"];
export type ObjectRoute = { to: ObjectRouteTo; id: string; objectType: string };

/**
 * An event's object as a link: the stored bare uuid re-prefixed, then
 * validated with that resource's own id schema. A type with no page, or an id
 * that is not the resource's shape, gets no link.
 */
export const objectRoute = (
	objectType: string | null,
	objectId: string | null,
): ObjectRoute | null => {
	if (objectType === null || objectId === null) return null;
	if (!Object.hasOwn(OBJECT_ROUTES, objectType)) return null;
	const route = OBJECT_ROUTES[objectType as keyof typeof OBJECT_ROUTES];
	const id = objectId.startsWith(route.prefix)
		? objectId
		: `${route.prefix}${objectId}`;
	return route.schema.safeParse(id).success
		? { to: route.to, id, objectType }
		: null;
};

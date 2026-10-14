import * as z from "zod";

import {
	benefitGrantIdSchema,
	benefitIdSchema,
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

/** Every field heals with `.catch`, so a hand-edited URL falls back to the newest page. */
export const eventsSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	type: z.string().optional().catch(undefined),
	objectType: z.string().min(1).optional().catch(undefined),
	objectId: z.string().min(1).optional().catch(undefined),
});

export type EventsSearch = z.infer<typeof eventsSearchSchema>;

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
	// The lane rejects an empty term, so a cleared box sends no filter.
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
	benefit: { prefix: "ben_", to: "/benefits/$id", schema: benefitIdSchema },
	benefit_grant: {
		prefix: "bgr_",
		to: "/benefit-grants/$id",
		schema: benefitGrantIdSchema,
	},
} as const;

export type ObjectRouteTo =
	(typeof OBJECT_ROUTES)[keyof typeof OBJECT_ROUTES]["to"];
export type ObjectRoute = { to: ObjectRouteTo; id: string; objectType: string };

/** Events store bare uuids, so the id is re-prefixed and checked against the resource's own id schema. */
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

/** A public id found on its own, such as a job payload's `cus_…`, matched to its record page by prefix. */
export const recordRouteForId = (id: string): ObjectRoute | null => {
	for (const [objectType, route] of Object.entries(OBJECT_ROUTES)) {
		if (id.startsWith(route.prefix)) return objectRoute(objectType, id);
	}
	return null;
};

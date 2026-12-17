import * as z from "zod";

import {
	benefitGrantIdSchema,
	benefitIdSchema,
	checkoutSessionIdSchema,
	creditNoteIdSchema,
	customerIdSchema,
	discountIdSchema,
	DOMAIN_LIST_LIMIT_DEFAULT,
	invoiceIdSchema,
	meterIdSchema,
	paymentIntentIdSchema,
	payoutIdSchema,
	priceIdSchema,
	productIdSchema,
	receiptIdSchema,
	refundIdSchema,
	subscriptionIdSchema,
	transactionIdSchema,
	webhookEndpointIdSchema,
} from "../../../../src/lanes/domain/contract";
import type { EventListQueryInput } from "../../../../src/lanes/domain/contract";
import { orderSearchField } from "../../components/data-table/search-fields";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

export const eventsSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	type: z.string().optional().catch(undefined),
	objectType: z.string().min(1).optional().catch(undefined),
	objectId: z.string().min(1).optional().catch(undefined),
	order: orderSearchField,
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
	if (type !== "") query.type = type;
	if (search.objectType !== undefined) query.objectType = search.objectType;
	if (search.objectId !== undefined) query.objectId = search.objectId;
	if (search.order !== undefined) query.order = search.order;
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
	credit_note: {
		prefix: "cn_",
		to: "/credit-notes/$id",
		schema: creditNoteIdSchema,
	},
	payout: { prefix: "po_", to: "/payouts/$id", schema: payoutIdSchema },
	refund: { prefix: "ref_", to: "/refunds/$id", schema: refundIdSchema },
	payment_receipt: {
		prefix: "rcpt_",
		to: "/receipts/$id",
		schema: receiptIdSchema,
	},
} as const;

export type ObjectRouteTo =
	(typeof OBJECT_ROUTES)[keyof typeof OBJECT_ROUTES]["to"];
export type ObjectRoute = { to: ObjectRouteTo; id: string; objectType: string };

const OBJECT_ROUTE_MAP = new Map<
	string,
	(typeof OBJECT_ROUTES)[keyof typeof OBJECT_ROUTES]
>(Object.entries(OBJECT_ROUTES));

export const objectRoute = (
	objectType: string | null,
	objectId: string | null,
): ObjectRoute | null => {
	if (objectType === null || objectId === null) return null;
	const route = OBJECT_ROUTE_MAP.get(objectType);
	if (route === undefined) return null;
	const id = objectId.startsWith(route.prefix)
		? objectId
		: `${route.prefix}${objectId}`;
	return route.schema.safeParse(id).success
		? { to: route.to, id, objectType }
		: null;
};

export const recordRouteForId = (id: string): ObjectRoute | null => {
	for (const [objectType, route] of Object.entries(OBJECT_ROUTES)) {
		if (id.startsWith(route.prefix)) return objectRoute(objectType, id);
	}
	return null;
};

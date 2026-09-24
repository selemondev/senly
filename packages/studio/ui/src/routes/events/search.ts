import * as z from "zod";

import {
	DOMAIN_LIST_LIMIT_DEFAULT,
	DOMAIN_LIST_LIMIT_MAX,
	paymentIntentIdSchema,
} from "../../../../src/lanes/domain/contract";
import type { EventListQueryInput } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields } from "../../lib/cursor-pager";

/**
 * The events list keeps its whole state in the URL, so a shared link or a
 * reload reproduces the exact page. Every field self-heals with `.catch(...)`,
 * so a hand-edited URL degrades to the newest page; the paging model is
 * `lib/cursor-pager.ts`'s.
 */
export const PAGE_SIZES = [25, 50, 100] as const;

export const eventsSearchSchema = z.object({
	limit: z.coerce
		.number()
		.int()
		.min(1)
		.max(DOMAIN_LIST_LIMIT_MAX)
		.catch(DOMAIN_LIST_LIMIT_DEFAULT),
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

/**
 * The payment intent an event's object ref names, as the id the
 * `/payment-intents/$id` route accepts, or null when it names anything else.
 * `events.object_id` is stored and read back as the bare uuid while the route
 * takes `pi_<uuid>`, so the ref is re-prefixed here; anything that does not
 * come out well-formed is refused rather than linked to a 404.
 */
export const paymentIntentIdOfObjectRef = (
	objectType: string,
	objectId: string | null,
): string | null => {
	if (objectType !== "payment_intent" || objectId === null) return null;
	const id = objectId.startsWith("pi_") ? objectId : `pi_${objectId}`;
	return paymentIntentIdSchema.safeParse(id).success ? id : null;
};

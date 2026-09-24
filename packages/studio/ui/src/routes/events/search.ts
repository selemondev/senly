import * as z from "zod";

import {
	DOMAIN_LIST_LIMIT_DEFAULT,
	DOMAIN_LIST_LIMIT_MAX,
	paymentIntentIdSchema,
} from "../../../../src/lanes/domain/contract";
import type { EventListQueryInput } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields } from "../../lib/cursor-pager";

/**
 * The events list keeps its whole state in the URL — page size, the cursor on
 * screen, which page that is, and the filters (event `type`, and an object
 * this list was narrowed to). A shared link reproduces the exact page; a
 * reload does not throw the reader to page one.
 *
 * Every field self-heals with `.catch(...)`: a hand-edited URL degrades to
 * the newest page rather than an error boundary. The paging model is every
 * list's: see `lib/cursor-pager.ts`.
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

/** Turn the validated search into the wire query the lane's list route reads. */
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
 * `/payment-intents/$id` route accepts — or null when the ref points nowhere
 * this studio can show. Only payment intents have a Layer A page in this
 * phase, so every other object type stays plain text.
 *
 * Senly stores `events.object_id` as the bare uuid (the write path strips
 * the public prefix) and hands it back that way on every read — the list,
 * the detail and the runtime frames alike — while the detail route takes
 * the public `pi_<uuid>`. So the ref is re-prefixed here; one that already
 * carries `pi_` is taken as is, and anything that does not come out as a
 * well-formed intent id is refused rather than linked to a page that would
 * only 404.
 */
export const paymentIntentIdOfObjectRef = (
	objectType: string,
	objectId: string | null,
): string | null => {
	if (objectType !== "payment_intent" || objectId === null) return null;
	const id = objectId.startsWith("pi_") ? objectId : `pi_${objectId}`;
	return paymentIntentIdSchema.safeParse(id).success ? id : null;
};

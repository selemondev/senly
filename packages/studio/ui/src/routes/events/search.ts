import * as z from "zod";

import {
	DOMAIN_LIST_LIMIT_DEFAULT,
	DOMAIN_LIST_LIMIT_MAX,
} from "../../../../src/lanes/domain/contract";
import type { EventListQueryInput } from "../../../../src/lanes/domain/contract";

/**
 * The events list keeps its whole state in the URL — page size, the cursor on
 * screen, the trail of cursors behind it, and the filters (event `type`, and
 * an object this list was narrowed to). A shared link reproduces the exact
 * page; a reload does not throw the reader to page one.
 *
 * Every field self-heals with `.catch(...)`: a hand-edited URL degrades to
 * the newest page rather than an error boundary. The paging model is the
 * customers list's exactly — the lane forwards the SDK's cursors verbatim and
 * pages id-descending, so `ending_before` walks forward into older events
 * while the way back is the trail of cursors already used, not a reverse
 * cursor. See `routes/customers/search.ts` for the full rationale.
 */
export const PAGE_SIZES = [25, 50, 100] as const;

/** Repeated `trail` params arrive as an array; a single one as a string. */
const toCursorTrail = (value: unknown): string[] => {
	const raw = Array.isArray(value) ? value : [value];
	const trail: string[] = [];
	for (const item of raw) {
		if (typeof item === "string" && item !== "") trail.push(item);
	}
	return trail;
};

export const eventsSearchSchema = z.object({
	limit: z.coerce
		.number()
		.int()
		.min(1)
		.max(DOMAIN_LIST_LIMIT_MAX)
		.catch(DOMAIN_LIST_LIMIT_DEFAULT),
	/** Cursor of the page on screen: rows older than this id. */
	ending_before: z.string().min(1).optional().catch(undefined),
	/** Cursors of the pages behind this one, oldest hop first. */
	trail: z.preprocess(toCursorTrail, z.array(z.string())).catch([]),
	/** Forwarded, never produced by the pager: "rows newer than this id". */
	starting_after: z.string().min(1).optional().catch(undefined),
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
	trail: [],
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
 * Where a runtime event's object ref points, when it points anywhere this
 * studio can show. Only payment intents have a Layer A page in this phase, so
 * a `payment_intent` id with the SDK's own `pi_` prefix links there and every
 * other object ref stays plain text. The prefix guard keeps a malformed ref
 * from composing a link to a page that would only 404.
 */
export const objectRefHref = (
	objectType: string,
	objectId: string | null,
): string | null => {
	if (objectType !== "payment_intent" || objectId === null) return null;
	if (!objectId.startsWith("pi_")) return null;
	return `/payment-intents/${objectId}`;
};

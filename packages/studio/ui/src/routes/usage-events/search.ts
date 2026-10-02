import * as z from "zod";

import {
	customerIdSchema,
	DOMAIN_LIST_LIMIT_DEFAULT,
	usageEventIdSchema,
} from "../../../../src/lanes/domain/contract";
import type { UsageEventListQueryInput } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";
import {
	eventNameSearch,
	isCalendarDay,
	PERIOD_ORDER,
	utcDayEnd,
	utcDayStart,
} from "../meters/search";

/** A `YYYY-MM-DD` the calendar has; anything else heals to no bound. */
const daySearch = z.string().refine(isCalendarDay).optional().catch(undefined);

/** `null` while partly filled: a partial date box reports `""` like a cleared one, so `validity.badInput` tells them apart. */
export type DateBoxText = string | null;

/** Date boxes report a year being typed as `0002`, `0020`, `0202`, so only a four-digit year counts as finished. */
const dateBoxDay = (text: DateBoxText): string | undefined | null => {
	if (text === null) return null;
	if (text === "") return undefined;
	return isCalendarDay(text) && !text.startsWith("0") ? text : null;
};

export type DateBounds = { from?: string; to?: string };

export type DateDraft = { from: DateBoxText; to: DateBoxText };

export type DateDraftVerdict = { send: DateBounds | null; toError?: string };

/** An unfinished box keeps the URL's bound; a To before From is held, not sent, since the URL would drop it. */
export const dateDraftVerdict = (
	draft: DateDraft,
	url: DateBounds,
): DateDraftVerdict => {
	const fromDay = dateBoxDay(draft.from);
	const toDay = dateBoxDay(draft.to);
	const from = fromDay === null ? url.from : fromDay;
	const to = toDay === null ? url.to : toDay;
	if (from !== undefined && to !== undefined && to < from) {
		return { send: null, toError: PERIOD_ORDER };
	}
	return from === url.from && to === url.to
		? { send: null }
		: { send: { from, to } };
};

/** Every field heals with `.catch`; `from` and `to` are whole UTC days, both included. */
export const usageEventsSearchSchema = z
	.object({
		limit: pageSizeField,
		...cursorSearchFields,
		// The lane rejects a cursor that is not a usage event id, so a bad one falls back to the first page.
		starting_after: usageEventIdSchema.optional().catch(undefined),
		ending_before: usageEventIdSchema.optional().catch(undefined),
		customer: customerIdSchema.optional().catch(undefined),
		event_name: eventNameSearch,
		from: daySearch,
		to: daySearch,
	})
	.transform((search) => {
		const paged =
			search.starting_after === undefined
				? search
				: { ...search, ending_before: undefined };
		// The lane rejects `to` before `from`, so `to` is dropped and the list still loads.
		return paged.from !== undefined &&
			paged.to !== undefined &&
			paged.to < paged.from
			? { ...paged, to: undefined }
			: paged;
	});

export type UsageEventsSearch = z.infer<typeof usageEventsSearchSchema>;

export const initialUsageEventsSearch: UsageEventsSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
};

/** The lane's `to` is inclusive, so the To day ends at its last millisecond. */
export const usageEventQueryFromSearch = (
	search: UsageEventsSearch,
): UsageEventListQueryInput => {
	const query: UsageEventListQueryInput = { limit: search.limit };
	if (search.starting_after !== undefined) {
		query.startingAfter = search.starting_after;
	}
	if (search.ending_before !== undefined) {
		query.endingBefore = search.ending_before;
	}
	if (search.customer !== undefined) query.customer = search.customer;
	if (search.event_name !== undefined) query.eventName = search.event_name;
	if (search.from !== undefined) query.from = utcDayStart(search.from);
	if (search.to !== undefined) query.to = utcDayEnd(search.to);
	return query;
};

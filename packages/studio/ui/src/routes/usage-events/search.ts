import * as z from "zod";

import {
	customerIdSchema,
	DOMAIN_LIST_LIMIT_DEFAULT,
	usageEventIdSchema,
} from "../../../../src/lanes/domain/contract";
import type { UsageEventListQueryInput } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields } from "../../lib/cursor-pager";
import {
	eventNameSearch,
	isCalendarDay,
	PAGE_SIZES,
	utcDayEnd,
	utcDayStart,
} from "../meters/search";

const isPageSize = (value: number): boolean =>
	PAGE_SIZES.some((size) => size === value);

/** A `YYYY-MM-DD` the calendar has; anything else heals to no bound. */
const daySearch = z.string().refine(isCalendarDay).optional().catch(undefined);

/**
 * What a date filter's box sends to the URL: the day, `undefined` to clear
 * the bound, or `null` to hold. A date box reports a year being typed as
 * `0002`, `0020`, `0202`, so only a four-digit year is taken as finished.
 */
export const dateFilterDay = (text: string): string | undefined | null => {
	if (text === "") return undefined;
	return isCalendarDay(text) && !text.startsWith("0") ? text : null;
};

/**
 * The usage events list keeps its whole state in the URL, as the meters list
 * does. `from` and `to` are whole UTC days, both included.
 */
export const usageEventsSearchSchema = z
	.object({
		// Held to the picker's sizes, not the lane's range: a limit the select
		// has no item for would leave it showing nothing.
		limit: z.coerce
			.number()
			.int()
			.refine(isPageSize)
			.catch(DOMAIN_LIST_LIMIT_DEFAULT),
		...cursorSearchFields,
		// The lane refuses a cursor that is not a usage event id, so a
		// hand-edited one heals to the first page instead of an invalid_query.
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
		// The lane refuses `to` before `from`. The end gives way, as the newer
		// cursor does above, so the list still loads.
		return paged.from !== undefined &&
			paged.to !== undefined &&
			paged.to < paged.from
			? { ...paged, to: undefined }
			: paged;
	});

export type UsageEventsSearch = z.infer<typeof usageEventsSearchSchema>;

/** The search a usage events link starts from: first page, no filter. */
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

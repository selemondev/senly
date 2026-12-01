import * as z from "zod";

import {
	customerIdSchema,
	DOMAIN_LIST_LIMIT_DEFAULT,
	usageEventIdSchema,
} from "../../../../src/lanes/domain/contract";
import type { UsageEventListQueryInput } from "../../../../src/lanes/domain/contract";
import { orderSearchField } from "../../components/data-table/search-fields";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";
import {
	dayEndIso,
	dayStartIso,
	eventNameSearch,
	isCalendarDay,
	PERIOD_ORDER,
} from "../meters/search";

const daySearch = z.string().refine(isCalendarDay).optional().catch(undefined);

export type DateBounds = { from?: string; to?: string };

export type DateDraft = { from: string; to: string };

export type DateDraftVerdict = { send: DateBounds | null; toError?: string };

export const dateDraftVerdict = (
	draft: DateDraft,
	url: DateBounds,
): DateDraftVerdict => {
	const from = draft.from === "" ? undefined : draft.from;
	const to = draft.to === "" ? undefined : draft.to;
	if (from !== undefined && to !== undefined && to < from) {
		return { send: null, toError: PERIOD_ORDER };
	}
	return from === url.from && to === url.to
		? { send: null }
		: { send: { from, to } };
};

export const usageEventsSearchSchema = z
	.object({
		limit: pageSizeField,
		...cursorSearchFields,
		starting_after: usageEventIdSchema.optional().catch(undefined),
		ending_before: usageEventIdSchema.optional().catch(undefined),
		customer: customerIdSchema.optional().catch(undefined),
		event_name: eventNameSearch,
		from: daySearch,
		to: daySearch,
		order: orderSearchField,
	})
	.transform((search) => {
		const paged =
			search.starting_after === undefined
				? search
				: { ...search, ending_before: undefined };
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

export const usageEventQueryFromSearch = (
	search: UsageEventsSearch,
	timeZone: string,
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
	if (search.from !== undefined) {
		query.from = dayStartIso(search.from, timeZone);
	}
	if (search.order !== undefined) query.order = search.order;
	if (search.to !== undefined) query.to = dayEndIso(search.to, timeZone);
	return query;
};

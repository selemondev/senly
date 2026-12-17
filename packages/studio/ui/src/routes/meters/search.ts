import * as z from "zod";

import {
	DOMAIN_LIST_LIMIT_DEFAULT,
	meterIdSchema,
} from "../../../../src/lanes/domain/contract";
import type {
	MeterListQueryInput,
	MeterUsageQuery,
} from "../../../../src/lanes/domain/contract";
import { orderSearchField } from "../../components/data-table/search-fields";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";
import { toActive } from "../webhooks/search";
import { nextDay, zonedDayEnd, zonedDayStart } from "./usage-series";

export const eventNameSearch = z
	.string()
	.trim()
	.min(1)
	.max(255)
	.optional()
	.catch(undefined);

export const metersSearchSchema = z
	.object({
		limit: pageSizeField,
		...cursorSearchFields,
		starting_after: meterIdSchema.optional().catch(undefined),
		ending_before: meterIdSchema.optional().catch(undefined),
		active: z.preprocess(toActive, z.boolean().optional()).catch(undefined),
		event_name: eventNameSearch,
		order: orderSearchField,
	})
	.transform((search) =>
		search.starting_after === undefined
			? search
			: { ...search, ending_before: undefined },
	);

export type MetersSearch = z.infer<typeof metersSearchSchema>;

export const initialMetersSearch: MetersSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
};

export const meterQueryFromSearch = (
	search: MetersSearch,
): MeterListQueryInput => {
	const query: MeterListQueryInput = { limit: search.limit };
	if (search.starting_after !== undefined) {
		query.startingAfter = search.starting_after;
	}
	if (search.ending_before !== undefined) {
		query.endingBefore = search.ending_before;
	}
	if (search.active !== undefined) query.active = search.active;
	if (search.event_name !== undefined) query.eventName = search.event_name;
	if (search.order !== undefined) query.order = search.order;
	return query;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

export const isCalendarDay = (text: string): boolean => {
	if (!DAY.test(text)) return false;
	const at = new Date(`${text}T00:00:00.000Z`);
	return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === text;
};

export const dayStartIso = (day: string, timeZone: string): string =>
	new Date(zonedDayStart(day, timeZone)).toISOString();

export const dayEndIso = (day: string, timeZone: string): string =>
	new Date(zonedDayEnd(day, timeZone)).toISOString();

const DAY_REQUIRED = "Enter a date";
export const PERIOD_ORDER = "Choose a To date on or after the From date";

type UsagePeriodErrors = { from?: string; to?: string };

export type UsagePeriod =
	| { state: "idle" }
	| ({ state: "invalid" } & UsagePeriodErrors)
	| { state: "ready"; query: MeterUsageQuery };

export const usagePeriodQuery = (
	customer: string | null,
	from: string,
	to: string,
	timeZone: string,
): UsagePeriod => {
	const errors: UsagePeriodErrors = {};
	if (!isCalendarDay(from)) errors.from = DAY_REQUIRED;
	if (!isCalendarDay(to)) errors.to = DAY_REQUIRED;
	else if (errors.from === undefined && to < from) errors.to = PERIOD_ORDER;
	if (errors.from !== undefined || errors.to !== undefined) {
		return { state: "invalid", ...errors };
	}
	if (customer === null) return { state: "idle" };
	return {
		state: "ready",
		query: {
			customer,
			start: dayStartIso(from, timeZone),
			end: dayStartIso(nextDay(to), timeZone),
		},
	};
};

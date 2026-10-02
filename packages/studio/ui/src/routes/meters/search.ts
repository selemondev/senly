import * as z from "zod";

import {
	DOMAIN_LIST_LIMIT_DEFAULT,
	meterIdSchema,
} from "../../../../src/lanes/domain/contract";
import type {
	MeterListQueryInput,
	MeterUsage,
	MeterUsageQuery,
} from "../../../../src/lanes/domain/contract";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";
import { toActive } from "../webhooks/search";

/** The SDK stores 1–255 characters; anything else heals to no filter. */
export const eventNameSearch = z
	.string()
	.trim()
	.min(1)
	.max(255)
	.optional()
	.catch(undefined);

/** Every field heals with `.catch`, so a hand-edited URL falls back to the first unfiltered page. */
export const metersSearchSchema = z
	.object({
		limit: pageSizeField,
		...cursorSearchFields,
		// The lane rejects a cursor that is not a meter id, so a bad one falls back to the first page.
		starting_after: meterIdSchema.optional().catch(undefined),
		ending_before: meterIdSchema.optional().catch(undefined),
		active: z.preprocess(toActive, z.boolean().optional()).catch(undefined),
		event_name: eventNameSearch,
	})
	// The lane rejects both cursors together, so a URL carrying both keeps only `starting_after`.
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
	return query;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

/** Engines roll `2026-02-30` into March, so the round trip rejects it. */
export const isCalendarDay = (text: string): boolean => {
	if (!DAY.test(text)) return false;
	const at = new Date(`${text}T00:00:00.000Z`);
	return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === text;
};

export const utcDayStart = (day: string): string => `${day}T00:00:00.000Z`;
export const utcDayEnd = (day: string): string => `${day}T23:59:59.999Z`;

const utcNextDay = (day: string): string => {
	const at = new Date(utcDayStart(day));
	at.setUTCDate(at.getUTCDate() + 1);
	return at.toISOString();
};

const dayOf = (at: Date): string => at.toISOString().slice(0, 10);

export const currentMonthUtc = (now: Date): { from: string; to: string } => {
	const year = now.getUTCFullYear();
	const month = now.getUTCMonth();
	return {
		from: dayOf(new Date(Date.UTC(year, month, 1))),
		to: dayOf(new Date(Date.UTC(year, month + 1, 0))),
	};
};

const DAY_REQUIRED = "Enter a date";
export const PERIOD_ORDER = "Choose a To date on or after the From date";

export type UsagePeriod =
	| { state: "idle" }
	| { state: "invalid"; from?: string; to?: string }
	| { state: "ready"; query: MeterUsageQuery };

/** The SDK's window is `[start, end)`, so `end` is the day after `to` to include it. */
export const usagePeriodQuery = (
	customer: string | null,
	from: string,
	to: string,
): UsagePeriod => {
	const errors: { from?: string; to?: string } = {};
	if (!isCalendarDay(from)) errors.from = DAY_REQUIRED;
	if (!isCalendarDay(to)) errors.to = DAY_REQUIRED;
	else if (errors.from === undefined && to < from) errors.to = PERIOD_ORDER;
	if (errors.from !== undefined || errors.to !== undefined) {
		return { state: "invalid", ...errors };
	}
	if (customer === null) return { state: "idle" };
	return {
		state: "ready",
		query: { customer, start: utcDayStart(from), end: utcNextDay(to) },
	};
};

export type UsageFiguresView =
	| { state: "pick-customer" }
	| { state: "fix-period" }
	| { state: "loading" }
	| { state: "shown"; usage: MeterUsage };

/** Figures only show beside the dates they were read for, so an invalid period shows none. */
export const usageFiguresView = (
	customer: string | null,
	period: UsagePeriod,
	usage: MeterUsage | undefined,
): UsageFiguresView => {
	if (customer === null) return { state: "pick-customer" };
	if (period.state === "invalid") return { state: "fix-period" };
	return usage === undefined ? { state: "loading" } : { state: "shown", usage };
};

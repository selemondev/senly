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
import { cursorSearchFields } from "../../lib/cursor-pager";
import { toActive } from "../webhooks/search";

/**
 * The meters list keeps its whole state in the URL, so a shared link or a
 * reload reproduces the exact page. Every field self-heals with `.catch(...)`,
 * so a hand-edited URL degrades to the first unfiltered page; the paging
 * model is `lib/cursor-pager.ts`'s.
 */
export const PAGE_SIZES = [25, 50, 100] as const;

const isPageSize = (value: number): boolean =>
	PAGE_SIZES.some((size) => size === value);

/** The SDK stores 1–255 characters; anything else heals to no filter. */
export const eventNameSearch = z
	.string()
	.trim()
	.min(1)
	.max(255)
	.optional()
	.catch(undefined);

export const metersSearchSchema = z
	.object({
		// Held to the picker's sizes, not the lane's range: a limit the select
		// has no item for would leave it showing nothing.
		limit: z.coerce
			.number()
			.int()
			.refine(isPageSize)
			.catch(DOMAIN_LIST_LIMIT_DEFAULT),
		...cursorSearchFields,
		// The lane refuses a cursor that is not a meter id, so a hand-edited
		// one heals to the first page instead of an invalid_query.
		starting_after: meterIdSchema.optional().catch(undefined),
		ending_before: meterIdSchema.optional().catch(undefined),
		active: z.preprocess(toActive, z.boolean().optional()).catch(undefined),
		event_name: eventNameSearch,
	})
	// The lane refuses both cursors at once, and the pager reads a page with
	// `ending_before` as a backward read, so a URL carrying both keeps the
	// older page.
	.transform((search) =>
		search.starting_after === undefined
			? search
			: { ...search, ending_before: undefined },
	);

export type MetersSearch = z.infer<typeof metersSearchSchema>;

/** The search a meters link starts from: first page, no filter. */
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

/** What a date input holds. The round trip catches `2026-02-30`, which engines roll into March. */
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

/** The calendar month `now` falls in, in UTC, as a period's two date boxes hold it. */
export const currentMonthUtc = (now: Date): { from: string; to: string } => {
	const year = now.getUTCFullYear();
	const month = now.getUTCMonth();
	return {
		from: dayOf(new Date(Date.UTC(year, month, 1))),
		to: dayOf(new Date(Date.UTC(year, month + 1, 0))),
	};
};

const DAY_REQUIRED = "Enter a date";
const PERIOD_ORDER = "Choose a To date on or after the From date";

export type UsagePeriod =
	| { state: "idle" }
	| { state: "invalid"; from?: string; to?: string }
	| { state: "ready"; query: MeterUsageQuery };

/**
 * One customer's usage over whole UTC days, the To day included. The SDK's
 * window is `[start, end)`, so `end` is the day after `to`.
 */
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

/**
 * What the usage card shows under the period row. The query keeps its last
 * answer while the key changes, so a read counts only when it is the chosen
 * customer's and, once a valid period is sent, that period's own.
 */
export const usageFiguresView = (
	customer: string | null,
	period: UsagePeriod,
	read: { data: MeterUsage | undefined; isPlaceholderData: boolean },
): UsageFiguresView => {
	if (customer === null) return { state: "pick-customer" };
	const { data } = read;
	if (
		data !== undefined &&
		data.customerId === customer &&
		!(period.state === "ready" && read.isPlaceholderData)
	) {
		return { state: "shown", usage: data };
	}
	return period.state === "invalid"
		? { state: "fix-period" }
		: { state: "loading" };
};

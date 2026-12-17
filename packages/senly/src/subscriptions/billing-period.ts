import { ApiError } from "@senly/errors";
import { SubscriptionStatus } from "@senly/shared";

import {
	addZonedDays,
	addZonedMonths,
	daysInMonth,
	fromZonedParts,
	zonedParts,
} from "@/core/subscriptions/zoned-time";

export const INCOMPLETE_SUBSCRIPTION_EXPIRY_MS = 23 * 60 * 60 * 1000;

export const RENEWING_SUBSCRIPTION_STATUSES: SubscriptionStatus[] = [
	SubscriptionStatus.ACTIVE,
	SubscriptionStatus.PAST_DUE,
	SubscriptionStatus.UNPAID,
];

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const MAX_ANCHOR_SEARCH_PERIODS = 48;

export const addBillingPeriods = (
	anchor: Date,
	interval: string | null,
	count: number,
	zone: string,
	periods = 1,
): Date => {
	if (periods === 0) return new Date(anchor.getTime());
	switch (interval) {
		case "DAY":
			return addZonedDays(anchor, periods * count, zone);
		case "WEEK":
			return addZonedDays(anchor, periods * count * 7, zone);
		case "YEAR":
			return addZonedMonths(anchor, periods * count * 12, zone);
		default:
			return addZonedMonths(anchor, periods * count, zone);
	}
};

export const nextBillingPeriodEnd = (
	anchor: Date,
	periodEnd: Date,
	interval: string | null,
	count: number,
	zone: string,
): Date => {
	if (anchor.getTime() > periodEnd.getTime()) {
		let back = 0;
		while (
			addBillingPeriods(anchor, interval, count, zone, back - 1).getTime() >
			periodEnd.getTime()
		) {
			back -= 1;
		}
		let end = addBillingPeriods(anchor, interval, count, zone, back);
		while (end.getTime() <= periodEnd.getTime()) {
			back += 1;
			end = addBillingPeriods(anchor, interval, count, zone, back);
		}
		return end;
	}
	const periodsPerStep = interval === "YEAR" ? count * 12 : count;
	let periods: number;
	if (interval === "DAY" || interval === "WEEK") {
		const stepMs =
			interval === "DAY" ? count * MS_PER_DAY : count * 7 * MS_PER_DAY;
		periods = Math.max(
			1,
			Math.floor((periodEnd.getTime() - anchor.getTime()) / stepMs),
		);
	} else {
		const anchorParts = zonedParts(anchor, zone);
		const endParts = zonedParts(periodEnd, zone);
		const elapsedMonths =
			(endParts.year - anchorParts.year) * 12 +
			(endParts.month - anchorParts.month);
		periods = Math.max(1, Math.floor(elapsedMonths / periodsPerStep));
	}
	let end = addBillingPeriods(anchor, interval, count, zone, periods);
	while (
		periods > 1 &&
		addBillingPeriods(anchor, interval, count, zone, periods - 1).getTime() >
			periodEnd.getTime()
	) {
		periods -= 1;
		end = addBillingPeriods(anchor, interval, count, zone, periods);
	}
	while (end.getTime() <= periodEnd.getTime()) {
		periods += 1;
		end = addBillingPeriods(anchor, interval, count, zone, periods);
	}
	return end;
};

export const billingPeriodStartBefore = (
	anchor: Date,
	periodEnd: Date,
	interval: string | null,
	count: number,
	zone: string,
): Date => {
	let periods = 0;
	while (
		addBillingPeriods(anchor, interval, count, zone, periods).getTime() >=
		periodEnd.getTime()
	) {
		periods -= 1;
	}
	while (
		addBillingPeriods(anchor, interval, count, zone, periods + 1).getTime() <
		periodEnd.getTime()
	) {
		periods += 1;
	}
	return addBillingPeriods(anchor, interval, count, zone, periods);
};

export type FirstBillingPeriodInput = {
	start: Date;
	trialEnd: Date | null;
	anchor: Date | null;
	dayOfMonth: number | null;
	interval: string | null;
	intervalCount: number;
	zone: string;
};

export type FirstBillingPeriod = {
	periodStart: Date;
	periodEnd: Date;
	anchor: Date;
	fullPeriodStart: Date;
};

const dayOfMonthAnchor = (
	periodStart: Date,
	dayOfMonth: number,
	interval: string | null,
	count: number,
	zone: string,
): Date => {
	const start = zonedParts(periodStart, zone);
	const onDay = (year: number, month: number, day: number) =>
		fromZonedParts({ ...start, year, month, day }, zone);
	let year = start.year;
	let month = start.month;
	let first = onDay(
		year,
		month,
		Math.min(dayOfMonth, daysInMonth(year, month)),
	);
	if (first.getTime() <= periodStart.getTime()) {
		year += month === 12 ? 1 : 0;
		month = month === 12 ? 1 : month + 1;
		first = onDay(year, month, Math.min(dayOfMonth, daysInMonth(year, month)));
	}
	for (let periods = 0; periods < MAX_ANCHOR_SEARCH_PERIODS; periods += 1) {
		const candidate = zonedParts(
			addBillingPeriods(first, interval, count, zone, periods),
			zone,
		);
		if (daysInMonth(candidate.year, candidate.month) >= dayOfMonth) {
			return onDay(candidate.year, candidate.month, dayOfMonth);
		}
	}
	return first;
};

export const firstBillingPeriod = (
	input: FirstBillingPeriodInput,
): FirstBillingPeriod => {
	const periodStart = input.trialEnd ?? input.start;
	const { interval, intervalCount: count, zone } = input;
	let anchor = periodStart;
	if (input.anchor) {
		if (input.anchor.getTime() <= periodStart.getTime()) {
			throw new ApiError(
				input.trialEnd
					? "billing_cycle_anchor must be after trial_end"
					: "billing_cycle_anchor must be in the future",
				"VALIDATION_ERROR",
				400,
				{ param: "billing_cycle_anchor" },
			);
		}
		if (
			input.anchor.getTime() >
			addBillingPeriods(periodStart, interval, count, zone).getTime()
		) {
			throw new ApiError(
				"billing_cycle_anchor must be no later than one billing interval after the period start",
				"VALIDATION_ERROR",
				400,
				{ param: "billing_cycle_anchor" },
			);
		}
		anchor = input.anchor;
	} else if (input.dayOfMonth !== null) {
		if (interval !== "MONTH" && interval !== "YEAR") {
			throw new ApiError(
				"billing_cycle_anchor_config needs a monthly or yearly price",
				"VALIDATION_ERROR",
				400,
				{ param: "billing_cycle_anchor_config" },
			);
		}
		anchor = dayOfMonthAnchor(
			periodStart,
			input.dayOfMonth,
			interval,
			count,
			zone,
		);
	}
	const periodEnd = nextBillingPeriodEnd(
		anchor,
		periodStart,
		interval,
		count,
		zone,
	);
	const anchored = input.anchor !== null || input.dayOfMonth !== null;
	return {
		periodStart,
		periodEnd,
		anchor,
		fullPeriodStart: anchored
			? billingPeriodStartBefore(anchor, periodEnd, interval, count, zone)
			: periodStart,
	};
};

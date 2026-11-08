import { SubscriptionStatus } from "@senly/shared";

import {
	addZonedDays,
	addZonedMonths,
	zonedParts,
} from "@/core/subscriptions/zoned-time";

export const INCOMPLETE_SUBSCRIPTION_EXPIRY_MS = 23 * 60 * 60 * 1000;

export const RENEWING_SUBSCRIPTION_STATUSES: SubscriptionStatus[] = [
	SubscriptionStatus.ACTIVE,
	SubscriptionStatus.PAST_DUE,
	SubscriptionStatus.UNPAID,
];

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const addBillingPeriods = (
	anchor: Date,
	interval: string | null,
	count: number,
	zone: string,
	periods = 1,
): Date => {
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

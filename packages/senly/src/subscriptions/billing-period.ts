const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const INCOMPLETE_SUBSCRIPTION_EXPIRY_MS = 23 * 60 * 60 * 1000;

const addMonthsClamped = (anchor: Date, months: number): Date => {
	const totalMonths = anchor.getUTCMonth() + months;
	const year = anchor.getUTCFullYear() + Math.floor(totalMonths / 12);
	const month = ((totalMonths % 12) + 12) % 12;
	const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
	return new Date(
		Date.UTC(
			year,
			month,
			Math.min(anchor.getUTCDate(), lastDay),
			anchor.getUTCHours(),
			anchor.getUTCMinutes(),
			anchor.getUTCSeconds(),
			anchor.getUTCMilliseconds(),
		),
	);
};

export const addBillingPeriods = (
	anchor: Date,
	interval: string | null,
	count: number,
	periods = 1,
): Date => {
	switch (interval) {
		case "DAY":
			return new Date(anchor.getTime() + periods * count * MS_PER_DAY);
		case "WEEK":
			return new Date(anchor.getTime() + periods * count * 7 * MS_PER_DAY);
		case "YEAR":
			return addMonthsClamped(anchor, periods * count * 12);
		default:
			return addMonthsClamped(anchor, periods * count);
	}
};

export const nextBillingPeriodEnd = (
	anchor: Date,
	periodEnd: Date,
	interval: string | null,
	count: number,
): Date => {
	const stepMs =
		interval === "DAY"
			? count * MS_PER_DAY
			: interval === "WEEK"
				? count * 7 * MS_PER_DAY
				: null;
	const elapsedMonths =
		(periodEnd.getUTCFullYear() - anchor.getUTCFullYear()) * 12 +
		periodEnd.getUTCMonth() -
		anchor.getUTCMonth();
	let periods = Math.max(
		1,
		stepMs !== null
			? Math.floor((periodEnd.getTime() - anchor.getTime()) / stepMs)
			: Math.floor(elapsedMonths / (count * (interval === "YEAR" ? 12 : 1))),
	);
	let end = addBillingPeriods(anchor, interval, count, periods);
	while (end.getTime() <= periodEnd.getTime()) {
		periods += 1;
		end = addBillingPeriods(anchor, interval, count, periods);
	}
	return end;
};

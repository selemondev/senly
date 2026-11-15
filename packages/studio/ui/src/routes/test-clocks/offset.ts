const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const plural = (count: number, unit: string): string =>
	`${count} ${unit}${count === 1 ? "" : "s"}`;

export const offsetLabel = (frozenTime: string, now: number): string => {
	const delta = Date.parse(frozenTime) - now;
	const size = Math.abs(delta);
	const sign = delta < 0 ? "-" : "+";
	if (size >= DAY_MS) {
		return `${sign}${plural(Math.floor(size / DAY_MS), "day")}`;
	}
	if (size >= HOUR_MS) {
		return `${sign}${plural(Math.floor(size / HOUR_MS), "hour")}`;
	}
	if (size >= MINUTE_MS) {
		return `${sign}${plural(Math.floor(size / MINUTE_MS), "minute")}`;
	}
	return "None";
};

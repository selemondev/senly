export interface DateRange {
	from: Date | undefined;
	to?: Date | undefined;
}

export type CalendarMode = "single" | "multiple" | "range";

export type CalendarSelected = Date | Date[] | DateRange | undefined;

export type Matcher =
	| boolean
	| Date
	| Date[]
	| DateRange
	| { before: Date }
	| { after: Date }
	| { dayOfWeek: number[] }
	| ((date: Date) => boolean);

export type MoveBy =
	| "day"
	| "week"
	| "month"
	| "year"
	| "startOfWeek"
	| "endOfWeek";

export function startOfDay(date: Date): Date {
	return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function startOfMonth(date: Date): Date {
	return new Date(date.getFullYear(), date.getMonth(), 1);
}

export function addDays(date: Date, days: number): Date {
	return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

export function addMonths(date: Date, months: number): Date {
	const target = new Date(date.getFullYear(), date.getMonth() + months, 1);
	const last = new Date(
		target.getFullYear(),
		target.getMonth() + 1,
		0,
	).getDate();
	return new Date(
		target.getFullYear(),
		target.getMonth(),
		Math.min(date.getDate(), last),
	);
}

export function isSameDay(a: Date | undefined, b: Date | undefined): boolean {
	if (!a || !b) return a === b;
	return (
		a.getFullYear() === b.getFullYear() &&
		a.getMonth() === b.getMonth() &&
		a.getDate() === b.getDate()
	);
}

export function isSameMonth(a: Date, b: Date): boolean {
	return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth();
}

export function monthDiff(from: Date, to: Date): number {
	return (
		(to.getFullYear() - from.getFullYear()) * 12 +
		to.getMonth() -
		from.getMonth()
	);
}

function pad(value: number): string {
	return String(value).padStart(2, "0");
}

export function isoDate(date: Date): string {
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function monthId(date: Date): string {
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
}

function matchOne(date: Date, matcher: Matcher): boolean {
	if (matcher === true || matcher === false) return matcher;
	if (matcher instanceof Function) return matcher(date);
	if (matcher instanceof Date) return isSameDay(date, matcher);
	if (Array.isArray(matcher))
		return matcher.some((day) => isSameDay(date, day));
	if ("dayOfWeek" in matcher) return matcher.dayOfWeek.includes(date.getDay());
	if ("from" in matcher) {
		const { from, to } = matcher;
		if (!from) return false;
		if (!to) return isSameDay(date, from);
		const day = startOfDay(date);
		return day >= startOfDay(from) && day <= startOfDay(to);
	}
	if ("before" in matcher) return startOfDay(date) < startOfDay(matcher.before);
	return startOfDay(date) > startOfDay(matcher.after);
}

export function matches(
	date: Date,
	matcher: Matcher | Matcher[] | undefined,
): boolean {
	if (matcher === undefined) return false;
	if (Array.isArray(matcher))
		return matcher.some((item) => matchOne(date, item));
	return matchOne(date, matcher);
}

export function addToRange(
	date: Date,
	range: DateRange | undefined,
): DateRange | undefined {
	const from = range?.from;
	const to = range?.to;
	if (!from && !to) return { from: date, to: date };
	if (from && !to) {
		if (isSameDay(from, date)) return { from, to: date };
		if (date < from) return { from: date, to: from };
		return { from, to: date };
	}
	if (from && to) {
		if (isSameDay(from, date) && isSameDay(to, date)) return undefined;
		if (isSameDay(from, date)) return { from, to: date };
		if (isSameDay(to, date)) return { from: date, to: date };
		if (date < from) return { from: date, to };
		return { from, to: date };
	}
	return { from: date, to: date };
}

export function moveDate(
	date: Date,
	by: MoveBy,
	after: boolean,
	weekStartsOn: number,
): Date {
	const sign = after ? 1 : -1;
	if (by === "day") return addDays(date, sign);
	if (by === "week") return addDays(date, 7 * sign);
	if (by === "month") return addMonths(date, sign);
	if (by === "year") return addMonths(date, 12 * sign);
	const offset = (date.getDay() - weekStartsOn + 7) % 7;
	return by === "startOfWeek"
		? addDays(date, -offset)
		: addDays(date, 6 - offset);
}

function ordinal(day: number): string {
	const tens = day % 100;
	if (tens >= 11 && tens <= 13) return `${day}th`;
	const suffix = ["th", "st", "nd", "rd"][day % 10] ?? "th";
	return `${day}${day % 10 > 3 ? "th" : suffix}`;
}

export function dayLabel(date: Date): string {
	const weekday = date.toLocaleDateString("en-US", { weekday: "long" });
	const month = date.toLocaleDateString("en-US", { month: "long" });
	return `${weekday}, ${month} ${ordinal(date.getDate())}, ${date.getFullYear()}`;
}

export function monthWeeks(month: Date, weekStartsOn: number): Date[][] {
	const first = startOfMonth(month);
	const last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
	let cursor = addDays(first, -((first.getDay() - weekStartsOn + 7) % 7));
	const weeks: Date[][] = [];
	while (cursor <= last) {
		const week: Date[] = [];
		for (let index = 0; index < 7; index++) {
			week.push(cursor);
			cursor = addDays(cursor, 1);
		}
		weeks.push(week);
	}
	return weeks;
}

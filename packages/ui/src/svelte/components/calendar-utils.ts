export interface DateRange {
	from: Date | undefined;
	to?: Date | undefined;
}

export type DayOfWeek = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export type Matcher =
	| boolean
	| Date
	| Date[]
	| DateRange
	| { before: Date; after: Date }
	| { before: Date }
	| { after: Date }
	| { dayOfWeek: number | number[] }
	| ((date: Date) => boolean);

export type CalendarMode = "single" | "multiple" | "range";

export type CalendarSelected = Date | Date[] | DateRange | undefined;

export interface CalendarDay {
	date: Date;
	displayMonth: Date;
	outside: boolean;
	iso: string;
}

export interface CalendarWeek {
	key: string;
	days: CalendarDay[];
}

export interface CalendarMonth {
	date: Date;
	weeks: CalendarWeek[];
}

export type FocusMove =
	| "day"
	| "week"
	| "month"
	| "year"
	| "startOfWeek"
	| "endOfWeek";

const DAY_MS = 86_400_000;
const FIXED_WEEK_DAYS = 42;
const MAX_FOCUS_ATTEMPTS = 365;

export function startOfDay(date: Date): Date {
	return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function startOfMonth(date: Date): Date {
	return new Date(date.getFullYear(), date.getMonth(), 1);
}

export function endOfMonth(date: Date): Date {
	return new Date(date.getFullYear(), date.getMonth() + 1, 0);
}

export function addDays(date: Date, days: number): Date {
	return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

export function addMonths(date: Date, months: number): Date {
	const target = new Date(date.getFullYear(), date.getMonth() + months, 1);
	const last = endOfMonth(target).getDate();
	return new Date(
		target.getFullYear(),
		target.getMonth(),
		Math.min(date.getDate(), last),
	);
}

export function startOfWeek(date: Date, weekStartsOn: DayOfWeek): Date {
	return addDays(date, -((date.getDay() - weekStartsOn + 7) % 7));
}

export function endOfWeek(date: Date, weekStartsOn: DayOfWeek): Date {
	return addDays(startOfWeek(date, weekStartsOn), 6);
}

export function isSameDay(a: Date, b: Date): boolean {
	return (
		a.getFullYear() === b.getFullYear() &&
		a.getMonth() === b.getMonth() &&
		a.getDate() === b.getDate()
	);
}

export function isSameMonth(a: Date, b: Date): boolean {
	return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth();
}

export function differenceInCalendarDays(later: Date, earlier: Date): number {
	return Math.round(
		(Date.UTC(later.getFullYear(), later.getMonth(), later.getDate()) -
			Date.UTC(earlier.getFullYear(), earlier.getMonth(), earlier.getDate())) /
			DAY_MS,
	);
}

export function differenceInCalendarMonths(later: Date, earlier: Date): number {
	return (
		(later.getFullYear() - earlier.getFullYear()) * 12 +
		later.getMonth() -
		earlier.getMonth()
	);
}

function pad(value: number, length = 2): string {
	return String(value).padStart(length, "0");
}

export function isoDate(date: Date): string {
	return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function isoMonth(date: Date): string {
	return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}`;
}

function ordinal(day: number): string {
	const tens = day % 100;
	if (tens >= 11 && tens <= 13) return `${day}th`;
	const suffix = ["th", "st", "nd", "rd"][day % 10] ?? "th";
	return `${day}${day % 10 > 3 ? "th" : suffix}`;
}

export const LONG_WEEKDAY = new Intl.DateTimeFormat("en-US", {
	weekday: "long",
});
const LONG_MONTH = new Intl.DateTimeFormat("en-US", { month: "long" });

export function formatFullDate(date: Date): string {
	return `${LONG_WEEKDAY.format(date)}, ${LONG_MONTH.format(date)} ${ordinal(date.getDate())}, ${date.getFullYear()}`;
}

export function formatMonthYear(date: Date): string {
	return `${LONG_MONTH.format(date)} ${date.getFullYear()}`;
}

function isDate(value: Matcher): value is Date {
	return value instanceof Date;
}

export function isDateRange(value: CalendarSelected): value is DateRange {
	return (
		value !== undefined && !(value instanceof Date) && !Array.isArray(value)
	);
}

export function rangeIncludesDate(
	range: DateRange,
	date: Date,
	excludeEnds: boolean,
): boolean {
	let { from, to } = range;
	const edge = excludeEnds ? 1 : 0;
	if (from && to) {
		if (differenceInCalendarDays(to, from) < 0) [from, to] = [to, from];
		return (
			differenceInCalendarDays(date, from) >= edge &&
			differenceInCalendarDays(to, date) >= edge
		);
	}
	if (!excludeEnds && to) return isSameDay(to, date);
	if (!excludeEnds && from) return isSameDay(from, date);
	return false;
}

function matches(date: Date, matcher: Matcher): boolean {
	if (matcher === true || matcher === false) return matcher;
	if (matcher instanceof Function) return matcher(date);
	if (isDate(matcher)) return isSameDay(date, matcher);
	if (Array.isArray(matcher))
		return matcher.some((day) => isSameDay(date, day));
	if ("from" in matcher) return rangeIncludesDate(matcher, date, false);
	if ("dayOfWeek" in matcher) {
		return Array.isArray(matcher.dayOfWeek)
			? matcher.dayOfWeek.includes(date.getDay())
			: matcher.dayOfWeek === date.getDay();
	}
	if ("before" in matcher && "after" in matcher) {
		const isDayBefore = differenceInCalendarDays(matcher.before, date) > 0;
		const isDayAfter = differenceInCalendarDays(matcher.after, date) < 0;
		return matcher.before > matcher.after
			? isDayAfter && isDayBefore
			: isDayBefore || isDayAfter;
	}
	if ("after" in matcher)
		return differenceInCalendarDays(date, matcher.after) > 0;
	return differenceInCalendarDays(matcher.before, date) > 0;
}

export function dateMatches(
	date: Date,
	matchers: Matcher | Matcher[] | undefined,
): boolean {
	if (matchers === undefined) return false;
	if (!Array.isArray(matchers)) return matches(date, matchers);
	const list: Matcher[] = matchers;
	if (list.every(isDate)) return list.some((day) => isSameDay(date, day));
	return list.some((matcher) => matches(date, matcher));
}

export function getMonths(
	displayMonths: Date[],
	weekStartsOn: DayOfWeek,
	fixedWeeks: boolean,
	lastDate: Date | undefined,
): CalendarMonth[] {
	return displayMonths.map((month) => {
		const first = startOfWeek(month, weekStartsOn);
		let last = endOfWeek(endOfMonth(month), weekStartsOn);
		if (lastDate) {
			const limit = endOfWeek(lastDate, weekStartsOn);
			if (last > limit) last = limit;
		}
		let count = differenceInCalendarDays(last, first) + 1;
		if (fixedWeeks && count < FIXED_WEEK_DAYS) count = FIXED_WEEK_DAYS;
		const weeks: CalendarWeek[] = [];
		for (let index = 0; index < count; index++) {
			const date = addDays(first, index);
			const day: CalendarDay = {
				date,
				displayMonth: month,
				outside: !isSameMonth(date, month),
				iso: isoDate(date),
			};
			if (index % 7 === 0) weeks.push({ key: day.iso, days: [day] });
			else weeks[weeks.length - 1]?.days.push(day);
		}
		return { date: month, weeks };
	});
}

function moveDate(
	move: FocusMove,
	date: Date,
	direction: 1 | -1,
	weekStartsOn: DayOfWeek,
): Date {
	switch (move) {
		case "day":
			return addDays(date, direction);
		case "week":
			return addDays(date, 7 * direction);
		case "month":
			return addMonths(date, direction);
		case "year":
			return addMonths(date, 12 * direction);
		case "startOfWeek":
			return startOfWeek(date, weekStartsOn);
		case "endOfWeek":
			return endOfWeek(date, weekStartsOn);
	}
}

export function getNextFocus(
	move: FocusMove,
	direction: 1 | -1,
	from: Date,
	navStart: Date | undefined,
	navEnd: Date | undefined,
	weekStartsOn: DayOfWeek,
	disabled: Matcher | Matcher[] | undefined,
	hidden: Matcher | Matcher[] | undefined,
): Date | undefined {
	let date = from;
	for (let attempt = 0; attempt <= MAX_FOCUS_ATTEMPTS; attempt++) {
		date = moveDate(move, date, direction, weekStartsOn);
		if (direction === -1 && navStart && date < navStart) date = navStart;
		if (direction === 1 && navEnd && date > navEnd) date = navEnd;
		if (!dateMatches(date, disabled) && !dateMatches(date, hidden)) return date;
	}
	return undefined;
}

export function addToRange(
	date: Date,
	range: DateRange | undefined,
	min: number,
	max: number,
	required: boolean,
): DateRange | undefined {
	const from = range?.from;
	const to = range?.to;
	let next: DateRange | undefined;
	if (!from && !to) {
		next = { from: date, to: min > 0 ? undefined : date };
	} else if (from && !to) {
		if (isSameDay(from, date)) {
			if (min === 0) next = { from, to: date };
			else if (required) next = { from, to: undefined };
			else next = undefined;
		} else if (date < from) {
			next = { from: date, to: from };
		} else {
			next = { from, to: date };
		}
	} else if (from && to) {
		if (isSameDay(from, date) && isSameDay(to, date)) {
			next = required ? { from, to } : undefined;
		} else if (isSameDay(from, date)) {
			next = { from, to: min > 0 ? undefined : date };
		} else if (isSameDay(to, date)) {
			next = { from: date, to: min > 0 ? undefined : date };
		} else if (date < from) {
			next = { from: date, to };
		} else {
			next = { from, to: date };
		}
	}
	if (next?.from && next.to) {
		const diff = differenceInCalendarDays(next.to, next.from);
		if ((max > 0 && diff > max) || (min > 1 && diff < min)) {
			next = { from: date, to: undefined };
		}
	}
	return next;
}

export type DateTimePickerMode = "datetime" | "date";

export interface Parts {
	year: number;
	month: number;
	day: number;
	hour: number;
	minute: number;
}

const VALUE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/;
const TYPED_DATE = /^\s*(\d{4})-(\d{1,2})-(\d{1,2})\s*$/;

function daysInMonth(year: number, month: number): number {
	if (month === 2) {
		const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
		return leap ? 29 : 28;
	}
	return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

export function pad(value: number): string {
	return String(value).padStart(2, "0");
}

export function parse(value: string | undefined): Parts | undefined {
	const match = value ? VALUE_PATTERN.exec(value) : null;
	if (!match) return undefined;
	const parts = {
		year: Number(match[1]),
		month: Number(match[2]),
		day: Number(match[3]),
		hour: Number(match[4] ?? 0),
		minute: Number(match[5] ?? 0),
	};
	const valid =
		parts.month >= 1 &&
		parts.month <= 12 &&
		parts.day >= 1 &&
		parts.day <= daysInMonth(parts.year, parts.month) &&
		parts.hour <= 23 &&
		parts.minute <= 59;
	return valid ? parts : undefined;
}

export function format(parts: Parts, mode: DateTimePickerMode): string {
	const date = `${String(parts.year).padStart(4, "0")}-${pad(parts.month)}-${pad(parts.day)}`;
	return mode === "date"
		? date
		: `${date}T${pad(parts.hour)}:${pad(parts.minute)}`;
}

export function bound(
	value: string | undefined,
	mode: DateTimePickerMode,
	edge: "min" | "max",
): string | undefined {
	const parts = parse(value);
	if (!parts) return undefined;
	const dateOnly = !/T\d{2}:\d{2}/.test(value ?? "");
	if (mode === "datetime" && dateOnly && edge === "max") {
		return format({ ...parts, hour: 23, minute: 59 }, mode);
	}
	return format(parts, mode);
}

export function typedDay(text: string): Parts | undefined {
	const match = TYPED_DATE.exec(text);
	if (!match) return undefined;
	return parse(`${match[1]}-${pad(Number(match[2]))}-${pad(Number(match[3]))}`);
}

export function partsOf(date: Date): Parts {
	return {
		year: date.getFullYear(),
		month: date.getMonth() + 1,
		day: date.getDate(),
		hour: date.getHours(),
		minute: date.getMinutes(),
	};
}

export function dayOf(parts: Parts): Date {
	return new Date(parts.year, parts.month - 1, parts.day);
}

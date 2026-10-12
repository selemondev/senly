import { localDateTimeMs } from "../discounts/write-form";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Calendar months in UTC, clamped like billing periods: 31 January plus a month is the last day of February. */
const plusMonthUtc = (at: Date): Date => {
	const next = new Date(at);
	next.setUTCDate(1);
	next.setUTCMonth(next.getUTCMonth() + 1);
	const lastDay = new Date(
		Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0),
	).getUTCDate();
	next.setUTCDate(Math.min(at.getUTCDate(), lastDay));
	return next;
};

export type AdvanceStep = "day" | "week" | "month";

export const ADVANCE_STEPS: ReadonlyArray<{
	step: AdvanceStep;
	label: string;
}> = [
	{ step: "day", label: "+1 day" },
	{ step: "week", label: "+1 week" },
	{ step: "month", label: "+1 month" },
];

export const advanceTarget = (
	frozenTime: string,
	step: AdvanceStep,
): string => {
	const at = new Date(frozenTime);
	switch (step) {
		case "day":
			return new Date(at.getTime() + DAY_MS).toISOString();
		case "week":
			return new Date(at.getTime() + 7 * DAY_MS).toISOString();
		case "month":
			return plusMonthUtc(at).toISOString();
	}
};

const pad = (value: number): string => String(value).padStart(2, "0");

/** A `datetime-local` value in the reader's zone, to the minute. */
export const localInputValue = (iso: string): string => {
	const at = new Date(iso);
	return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
};

export const ADVANCE_TIME_REQUIRED = "Enter a date and time to advance to.";
export const ADVANCE_TIME_BACKWARDS =
	"Test clocks only move forward. Choose a time after the clock's current time.";

/** Mirrors the API's backwards check so the common slip is caught before a round trip. */
export const parseAdvanceTo = (
	text: string,
	frozenTime: string,
): { ok: true; to: string } | { ok: false; message: string } => {
	const ms = localDateTimeMs(text.trim());
	if (ms === null) return { ok: false, message: ADVANCE_TIME_REQUIRED };
	if (ms <= new Date(frozenTime).getTime()) {
		return { ok: false, message: ADVANCE_TIME_BACKWARDS };
	}
	return { ok: true, to: new Date(ms).toISOString() };
};

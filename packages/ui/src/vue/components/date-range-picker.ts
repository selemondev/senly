import type { DateRange } from "./calendar";
import { addDays } from "./calendar";

export type DateRangeField = "start" | "end";

export interface DateRangePreset {
	label: string;
	range: (anchor: Date) => DateRange;
}

function spanPreset(label: string, days: number): DateRangePreset {
	return {
		label,
		range: (anchor) => ({ from: anchor, to: addDays(anchor, days) }),
	};
}

export const DEFAULT_PRESETS: DateRangePreset[] = [
	{
		label: "Weekend",
		range: (anchor) => {
			const saturday = addDays(anchor, (6 - anchor.getDay() + 7) % 7);
			return { from: saturday, to: addDays(saturday, 1) };
		},
	},
	spanPreset("3 days", 3),
	spanPreset("1 week", 7),
	spanPreset("2 weeks", 14),
];

export function daysBetween(from: Date, to: Date): number {
	return Math.round(
		(Date.UTC(to.getFullYear(), to.getMonth(), to.getDate()) -
			Date.UTC(from.getFullYear(), from.getMonth(), from.getDate())) /
			86_400_000,
	);
}

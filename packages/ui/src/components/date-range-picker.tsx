"use client";

import type { ComponentPropsWithoutRef } from "react";
import { useCallback, useMemo, useState } from "react";
import type { DateRange } from "react-day-picker";

import { cn } from "../lib/utils";
import { Button } from "./button";
import { Calendar } from "./calendar";

type DateRangeField = "start" | "end";

type DateRangePreset = {
	label: string;
	/** Range the preset produces from an anchor day (the start date, else `minDate`). */
	range: (anchor: Date) => DateRange;
};

type DateRangePickerProps = Omit<
	ComponentPropsWithoutRef<"div">,
	"defaultValue" | "onChange" | "title"
> & {
	title?: string;
	startLabel?: string;
	endLabel?: string;
	value?: DateRange;
	defaultValue?: DateRange;
	onChange?: (range: DateRange) => void;
	/** Earliest selectable day; days before it are disabled. Defaults to today. */
	minDate?: Date;
	presets?: DateRangePreset[];
	locale?: string;
};

const DAY_MS = 86_400_000;

function startOfDay(date: Date) {
	return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addDays(date: Date, days: number) {
	return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

function isSameDay(a: Date | undefined, b: Date | undefined) {
	if (!a || !b) return a === b;
	return (
		a.getFullYear() === b.getFullYear() &&
		a.getMonth() === b.getMonth() &&
		a.getDate() === b.getDate()
	);
}

/** Calendar days between two dates; DST-safe because both are local midnight. */
function daysBetween(from: Date, to: Date) {
	return Math.round(
		(Date.UTC(to.getFullYear(), to.getMonth(), to.getDate()) -
			Date.UTC(from.getFullYear(), from.getMonth(), from.getDate())) /
			DAY_MS,
	);
}

function spanPreset(label: string, days: number): DateRangePreset {
	return {
		label,
		range: (anchor) => ({ from: anchor, to: addDays(anchor, days) }),
	};
}

const DEFAULT_PRESETS: DateRangePreset[] = [
	{
		label: "Weekend",
		range: (anchor) => {
			// Saturday on or after the anchor, through Sunday.
			const saturday = addDays(anchor, (6 - anchor.getDay() + 7) % 7);
			return { from: saturday, to: addDays(saturday, 1) };
		},
	},
	spanPreset("3 days", 3),
	spanPreset("1 week", 7),
	spanPreset("2 weeks", 14),
];

const EMPTY_RANGE: DateRange = { from: undefined, to: undefined };

function DateRangePicker({
	className,
	title = "Dates",
	startLabel = "Start",
	endLabel = "End",
	value,
	defaultValue,
	onChange,
	minDate,
	presets = DEFAULT_PRESETS,
	locale,
	...props
}: DateRangePickerProps) {
	const today = useMemo(() => startOfDay(new Date()), []);
	const min = useMemo(
		() => (minDate ? startOfDay(minDate) : today),
		[minDate, today],
	);
	const [internal, setInternal] = useState<DateRange>(
		defaultValue ?? EMPTY_RANGE,
	);
	const range = value ?? internal;
	const from = range.from;
	const to = range.to;
	const [active, setActive] = useState<DateRangeField>(() =>
		from && !to ? "end" : "start",
	);
	const [month, setMonth] = useState<Date>(() => from ?? min);

	const commit = useCallback(
		(next: DateRange) => {
			if (value === undefined) setInternal(next);
			onChange?.(next);
		},
		[value, onChange],
	);

	const pickDay = useCallback(
		(day: Date) => {
			if ((from && to) || active === "start" || !from || day <= from) {
				commit({ from: day, to: undefined });
				setActive("end");
				return;
			}
			commit({ from, to: day });
			setActive("start");
		},
		[from, to, active, commit],
	);

	const clear = useCallback(() => {
		commit(EMPTY_RANGE);
		setActive("start");
	}, [commit]);

	const applyPreset = useCallback(
		(preset: DateRangePreset) => {
			const next = preset.range(from ?? min);
			commit(next);
			setActive("start");
			if (next.from) setMonth(next.from);
		},
		[from, min, commit],
	);

	const days = from && to ? daysBetween(from, to) : 0;
	const status =
		from && to
			? `${days} day${days === 1 ? "" : "s"}`
			: from
				? `Pick ${endLabel.toLocaleLowerCase(locale)} date`
				: "Add dates";

	return (
		<div
			data-slot="date-range-picker"
			className={cn("senly-date-range-picker", className)}
			{...props}
		>
			<div className="senly-date-range-picker__header">
				<span className="senly-date-range-picker__title">{title}</span>
				<span
					className="senly-date-range-picker__status"
					data-complete={from && to ? "" : undefined}
					aria-live="polite"
				>
					{status}
				</span>
			</div>

			<div className="senly-date-range-picker__surface">
				<div className="senly-date-range-picker__fields">
					{(
						[
							["start", startLabel, from],
							["end", endLabel, to],
						] as const
					).map(([field, label, date]) => (
						<button
							key={field}
							type="button"
							className="senly-date-range-picker__field"
							data-active={active === field ? "" : undefined}
							aria-pressed={active === field}
							onClick={() => setActive(field)}
						>
							<span className="senly-date-range-picker__field-label">
								{label}
							</span>
							<span
								className="senly-date-range-picker__field-value"
								data-placeholder={date ? undefined : ""}
							>
								{date
									? date.toLocaleDateString(locale, {
											month: "short",
											day: "numeric",
										})
									: "Add date"}
							</span>
						</button>
					))}
				</div>

				<Calendar
					mode="range"
					className="senly-date-range-picker__calendar"
					selected={from ? range : undefined}
					onSelect={(_next, day) => pickDay(day)}
					month={month}
					onMonthChange={setMonth}
					startMonth={min}
					disabled={{ before: min }}
					showOutsideDays={false}
					weekStartsOn={1}
				/>
			</div>

			<div className="senly-date-range-picker__footer">
				<div className="senly-date-range-picker__presets">
					{presets.map((preset) => {
						const preview = preset.range(from ?? min);
						const selected =
							isSameDay(preview.from, from) && isSameDay(preview.to, to);
						return (
							<Button
								key={preset.label}
								variant="outline"
								size="sm"
								className="senly-date-range-picker__preset"
								data-selected={selected ? "" : undefined}
								aria-pressed={selected}
								onClick={() => applyPreset(preset)}
							>
								{preset.label}
							</Button>
						);
					})}
				</div>
				<Button
					variant="ghost"
					size="sm"
					className="senly-date-range-picker__clear"
					disabled={!from}
					onClick={clear}
				>
					Clear
				</Button>
			</div>
		</div>
	);
}

export type { DateRange } from "react-day-picker";
export type { DateRangeField, DateRangePickerProps, DateRangePreset };
export { DateRangePicker };

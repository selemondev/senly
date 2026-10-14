"use client";

import type { ComponentPropsWithoutRef } from "react";
import type { MonthCaptionProps } from "react-day-picker";
import { DayPicker } from "react-day-picker";

import { cn } from "../lib/utils";

type ChevronProps = {
	orientation?: "up" | "down" | "left" | "right";
	className?: string;
};

function Chevron({ orientation, className }: ChevronProps) {
	const d =
		orientation === "left"
			? "m10 4-4 4 4 4"
			: orientation === "right"
				? "m6 4 4 4-4 4"
				: orientation === "up"
					? "m4 10 4-4 4 4"
					: "m4 6 4 4 4-4";
	return (
		<svg
			viewBox="0 0 16 16"
			fill="none"
			aria-hidden="true"
			className={cn("senly-calendar__chevron", className)}
		>
			<path
				d={d}
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	);
}

function MonthCaption({
	calendarMonth,
	displayIndex: _displayIndex,
	className,
	...props
}: MonthCaptionProps) {
	const date = calendarMonth.date;
	return (
		<div className={className} {...props}>
			{/* One inline wrapper keeps the space rendered; between flex items it is dropped from the accessible name. */}
			<span>
				<span className="senly-calendar__caption-month">
					{date.toLocaleDateString(undefined, { month: "long" })}
				</span>{" "}
				<span className="senly-calendar__caption-year">
					{date.getFullYear()}
				</span>
			</span>
		</div>
	);
}

const COMPONENTS = { Chevron, MonthCaption };
const FORMATTERS = {
	formatWeekdayName: (day: Date) =>
		day.toLocaleDateString(undefined, { weekday: "short" }).slice(0, 2),
};

type CalendarProps = ComponentPropsWithoutRef<typeof DayPicker>;

function Calendar({
	className,
	showOutsideDays = true,
	components,
	formatters,
	...props
}: CalendarProps) {
	return (
		<DayPicker
			showOutsideDays={showOutsideDays}
			data-slot="calendar"
			className={cn("senly-calendar", className)}
			components={components ? { ...COMPONENTS, ...components } : COMPONENTS}
			formatters={formatters ? { ...FORMATTERS, ...formatters } : FORMATTERS}
			{...props}
		/>
	);
}

export type { CalendarProps };
export { Calendar };

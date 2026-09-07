"use client";

import type { ComponentPropsWithoutRef } from "react";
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

type CalendarProps = ComponentPropsWithoutRef<typeof DayPicker>;

function Calendar({
	className,
	showOutsideDays = true,
	...props
}: CalendarProps) {
	return (
		<DayPicker
			showOutsideDays={showOutsideDays}
			data-slot="calendar"
			className={cn("senly-calendar", className)}
			components={{ Chevron }}
			{...props}
		/>
	);
}

export type { CalendarProps };
export { Calendar };

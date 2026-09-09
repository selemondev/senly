"use client";

import type { ComponentPropsWithoutRef } from "react";
import { useCallback, useMemo, useState } from "react";

import { cn } from "../lib/utils";
import { Calendar } from "./calendar";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

type DatePickerProps = Omit<
	ComponentPropsWithoutRef<"button">,
	"defaultValue" | "onChange" | "value"
> & {
	value?: Date;
	defaultValue?: Date;
	onChange?: (date: Date | undefined) => void;
	/** Earliest selectable day; days before it are disabled. */
	minDate?: Date;
	placeholder?: string;
	locale?: string;
};

function CalendarGlyph() {
	return (
		<svg
			viewBox="0 0 16 16"
			fill="none"
			aria-hidden="true"
			className="senly-date-picker__glyph"
		>
			<rect
				x="2.5"
				y="3.5"
				width="11"
				height="10"
				rx="1.5"
				stroke="currentColor"
				strokeWidth="1.5"
			/>
			<path
				d="M2.5 6.5h11M5.5 2v3M10.5 2v3"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
			/>
		</svg>
	);
}

function DatePicker({
	className,
	value,
	defaultValue,
	onChange,
	minDate,
	placeholder = "Pick a date",
	locale,
	disabled,
	...props
}: DatePickerProps) {
	const [internal, setInternal] = useState<Date | undefined>(defaultValue);
	const date = value === undefined ? internal : value;
	const [open, setOpen] = useState(false);
	const min = useMemo(
		() =>
			minDate
				? new Date(minDate.getFullYear(), minDate.getMonth(), minDate.getDate())
				: undefined,
		[minDate],
	);

	const select = useCallback(
		(next: Date | undefined) => {
			if (value === undefined) setInternal(next);
			onChange?.(next);
			setOpen(false);
		},
		[value, onChange],
	);

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				data-slot="date-picker"
				className={cn("senly-date-picker", className)}
				data-placeholder={date ? undefined : ""}
				disabled={disabled}
				{...props}
			>
				<CalendarGlyph />
				<span className="senly-date-picker__value">
					{date
						? date.toLocaleDateString(locale, {
								month: "short",
								day: "numeric",
								year: "numeric",
							})
						: placeholder}
				</span>
			</PopoverTrigger>
			<PopoverContent align="start" className="senly-date-picker__popover">
				<Calendar
					mode="single"
					selected={date}
					onSelect={select}
					defaultMonth={date ?? min}
					startMonth={min}
					disabled={min ? { before: min } : undefined}
					showOutsideDays={false}
				/>
			</PopoverContent>
		</Popover>
	);
}

export type { DatePickerProps };
export { DatePicker };

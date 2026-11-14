"use client";

import type { KeyboardEvent } from "react";
import { useCallback, useId, useMemo, useRef, useState } from "react";

import { cn } from "../lib/utils";
import { Button } from "./button";
import { Calendar } from "./calendar";
import { XIcon } from "./icons";
import { Input } from "./input";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

type DateTimePickerMode = "datetime" | "date";

type DateTimePickerProps = {
	mode?: DateTimePickerMode;
	value: string;
	onValueChange: (value: string) => void;
	id?: string;
	name?: string;
	disabled?: boolean;
	invalid?: boolean;
	placeholder?: string;
	clearable?: boolean;
	min?: string;
	max?: string;
	locale?: string;
	"aria-label"?: string;
	"aria-describedby"?: string;
	className?: string;
};

type Parts = {
	year: number;
	month: number;
	day: number;
	hour: number;
	minute: number;
};

const VALUE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/;

function daysInMonth(year: number, month: number) {
	if (month === 2) {
		const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
		return leap ? 29 : 28;
	}
	return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function parse(value: string | undefined): Parts | undefined {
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

function pad(value: number) {
	return String(value).padStart(2, "0");
}

function format(parts: Parts, mode: DateTimePickerMode) {
	const date = `${String(parts.year).padStart(4, "0")}-${pad(parts.month)}-${pad(parts.day)}`;
	return mode === "date"
		? date
		: `${date}T${pad(parts.hour)}:${pad(parts.minute)}`;
}

function bound(
	value: string | undefined,
	mode: DateTimePickerMode,
	edge: "min" | "max",
) {
	const parts = parse(value);
	if (!parts) return undefined;
	const dateOnly = !/T\d{2}:\d{2}/.test(value ?? "");
	if (mode === "datetime" && dateOnly && edge === "max")
		return format({ ...parts, hour: 23, minute: 59 }, mode);
	return format(parts, mode);
}

function partsOf(date: Date): Parts {
	return {
		year: date.getFullYear(),
		month: date.getMonth() + 1,
		day: date.getDate(),
		hour: date.getHours(),
		minute: date.getMinutes(),
	};
}

function dayOf(parts: Parts) {
	return new Date(parts.year, parts.month - 1, parts.day);
}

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

type TimeSegmentProps = {
	label: string;
	value: number | undefined;
	limit: number;
	disabled?: boolean;
	onCommit: (value: number) => void;
};

function TimeSegment({
	label,
	value,
	limit,
	disabled,
	onCommit,
}: TimeSegmentProps) {
	const [draft, setDraft] = useState<string | null>(null);
	const shown = draft ?? (value === undefined ? "" : pad(value));

	const step = (delta: number) => {
		const next = ((value ?? 0) + delta + limit + 1) % (limit + 1);
		setDraft(null);
		onCommit(next);
	};

	const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.key === "ArrowUp" || event.key === "ArrowDown") {
			event.preventDefault();
			step(event.key === "ArrowUp" ? 1 : -1);
		}
	};

	return (
		<Input
			className="senly-date-time-picker__segment"
			aria-label={label}
			inputMode="numeric"
			autoComplete="off"
			maxLength={2}
			placeholder="00"
			disabled={disabled}
			value={shown}
			onKeyDown={onKeyDown}
			onChange={(event) => {
				const digits = event.target.value.replace(/\D/g, "").slice(0, 2);
				setDraft(digits);
				const number = Number(digits);
				if (digits !== "" && number <= limit) onCommit(number);
			}}
			onBlur={() => setDraft(null)}
		/>
	);
}

function DateTimePicker({
	mode = "datetime",
	value,
	onValueChange,
	id,
	name,
	disabled,
	invalid,
	placeholder = mode === "date" ? "Pick a date" : "Pick a date and time",
	clearable,
	min,
	max,
	locale,
	"aria-label": ariaLabel,
	"aria-describedby": ariaDescribedBy,
	className,
}: DateTimePickerProps) {
	const parts = useMemo(() => parse(value), [value]);
	const minParts = useMemo(() => parse(min), [min]);
	const maxParts = useMemo(() => parse(max), [max]);
	const [open, setOpen] = useState(false);
	const [month, setMonth] = useState<Date>(() =>
		dayOf(parts ?? minParts ?? partsOf(new Date())),
	);
	const timeLabelId = useId();
	const valueId = useId();
	const popupRef = useRef<HTMLDivElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);

	const commit = useCallback(
		(next: Parts) => {
			let result = format(next, mode);
			const lowest = bound(min, mode, "min");
			const highest = bound(max, mode, "max");
			if (lowest && result < lowest) result = lowest;
			if (highest && result > highest) result = highest;
			onValueChange(result);
		},
		[mode, min, max, onValueChange],
	);

	const onOpenChange = (next: boolean) => {
		if (next) setMonth(dayOf(parts ?? minParts ?? partsOf(new Date())));
		setOpen(next);
	};

	const selectDay = (day: Date | undefined) => {
		if (!day) return;
		commit({
			...partsOf(day),
			hour: parts?.hour ?? 0,
			minute: parts?.minute ?? 0,
		});
		if (mode === "date") setOpen(false);
	};

	const setTime = (field: "hour" | "minute", next: number) => {
		const base = parts ?? { ...partsOf(new Date()), hour: 0, minute: 0 };
		commit({ ...base, [field]: next });
	};

	const now = () => {
		const current = partsOf(new Date());
		setMonth(dayOf(current));
		commit(current);
		if (mode === "date") setOpen(false);
	};

	const display = useMemo(() => {
		if (!parts) return undefined;
		const date =
			mode === "date"
				? dayOf(parts)
				: new Date(
						parts.year,
						parts.month - 1,
						parts.day,
						parts.hour,
						parts.minute,
					);
		return date.toLocaleString(locale, {
			month: "short",
			day: "numeric",
			year: "numeric",
			...(mode === "date"
				? {}
				: { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
		});
	}, [parts, mode, locale]);

	const disabledDays = useMemo(() => {
		const matchers = [];
		if (minParts) matchers.push({ before: dayOf(minParts) });
		if (maxParts) matchers.push({ after: dayOf(maxParts) });
		return matchers.length ? matchers : undefined;
	}, [minParts, maxParts]);

	const showClear = clearable && Boolean(value) && !disabled;

	return (
		<div
			data-slot="date-time-picker"
			className={cn("senly-date-time-picker", className)}
			data-clearable={showClear ? "" : undefined}
		>
			<Popover open={open} onOpenChange={onOpenChange}>
				<PopoverTrigger
					ref={triggerRef}
					type="button"
					id={id}
					name={name}
					className="senly-date-picker senly-date-time-picker__trigger"
					data-placeholder={display ? undefined : ""}
					disabled={disabled}
					aria-invalid={invalid || undefined}
					aria-label={ariaLabel}
					aria-describedby={
						ariaDescribedBy ? `${valueId} ${ariaDescribedBy}` : valueId
					}
				>
					<CalendarGlyph />
					<span id={valueId} className="senly-date-picker__value">
						{display ?? placeholder}
					</span>
				</PopoverTrigger>
				<PopoverContent
					ref={popupRef}
					align="start"
					initialFocus={() =>
						popupRef.current?.querySelector<HTMLElement>(
							'.rdp-day_button[tabindex="0"]',
						) ?? true
					}
					className="senly-date-picker__popover senly-date-time-picker__popover"
				>
					<Calendar
						mode="single"
						selected={parts ? dayOf(parts) : undefined}
						onSelect={selectDay}
						month={month}
						onMonthChange={setMonth}
						startMonth={minParts ? dayOf(minParts) : undefined}
						endMonth={maxParts ? dayOf(maxParts) : undefined}
						disabled={disabledDays}
						showOutsideDays={false}
					/>
					{mode === "datetime" ? (
						<div className="senly-date-time-picker__time">
							<span
								id={timeLabelId}
								className="senly-date-time-picker__time-label"
							>
								Time
							</span>
							<div
								role="group"
								aria-labelledby={timeLabelId}
								className="senly-date-time-picker__segments"
							>
								<TimeSegment
									label="Hours"
									value={parts?.hour}
									limit={23}
									onCommit={(hour) => setTime("hour", hour)}
								/>
								<span
									aria-hidden="true"
									className="senly-date-time-picker__colon"
								>
									:
								</span>
								<TimeSegment
									label="Minutes"
									value={parts?.minute}
									limit={59}
									onCommit={(minute) => setTime("minute", minute)}
								/>
							</div>
						</div>
					) : null}
					<div className="senly-date-time-picker__footer">
						<Button type="button" variant="ghost" size="sm" onClick={now}>
							{mode === "date" ? "Today" : "Now"}
						</Button>
						<Button
							type="button"
							variant="ghost"
							size="sm"
							onClick={() => onValueChange("")}
						>
							Clear
						</Button>
						<Button
							type="button"
							variant="outline"
							size="sm"
							className="senly-date-time-picker__done"
							onClick={() => setOpen(false)}
						>
							Done
						</Button>
					</div>
				</PopoverContent>
			</Popover>
			{showClear ? (
				<Button
					type="button"
					variant="ghost"
					size="icon-xs"
					className="senly-date-time-picker__clear"
					aria-label={mode === "date" ? "Clear date" : "Clear date and time"}
					onClick={() => {
						onValueChange("");
						triggerRef.current?.focus();
					}}
				>
					<XIcon />
				</Button>
			) : null}
		</div>
	);
}

export type { DateTimePickerMode, DateTimePickerProps };
export { DateTimePicker };

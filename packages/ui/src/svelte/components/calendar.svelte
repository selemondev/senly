<script lang="ts" module>
	export interface CalendarCaptionProps {
		month: Date;
		displayIndex: number;
		class: string;
		startMonth: Date | undefined;
		endMonth: Date | undefined;
		goToMonth: (month: Date) => void;
	}

	export interface CalendarFormatters {
		formatWeekdayName?: (day: Date) => string;
		formatDay?: (day: Date) => string;
	}
</script>

<script lang="ts">
	import type { Snippet } from "svelte";
	import type { HTMLAttributes } from "svelte/elements";

	import type {
		CalendarDay,
		CalendarMode,
		CalendarSelected,
		DayOfWeek,
		FocusMove,
		Matcher,
	} from "./calendar-utils.js";
	import {
		LONG_WEEKDAY,
		addDays,
		addMonths,
		addToRange,
		dateMatches,
		differenceInCalendarMonths,
		endOfMonth,
		formatFullDate,
		formatMonthYear,
		getMonths,
		getNextFocus,
		isDateRange,
		isSameDay,
		isSameMonth,
		isoDate,
		isoMonth,
		rangeIncludesDate,
		startOfDay,
		startOfMonth,
		startOfWeek,
	} from "./calendar-utils.js";
	import { cn } from "./cn.js";

	type Props = Omit<HTMLAttributes<HTMLDivElement>, "children" | "onselect"> & {
		mode?: CalendarMode;
		selected?: CalendarSelected;
		onSelect?: (selected: CalendarSelected, day: Date) => void;
		required?: boolean;
		min?: number;
		max?: number;
		month?: Date;
		defaultMonth?: Date;
		onMonthChange?: (month: Date) => void;
		startMonth?: Date;
		endMonth?: Date;
		disabled?: Matcher | Matcher[];
		hidden?: Matcher | Matcher[];
		showOutsideDays?: boolean;
		fixedWeeks?: boolean;
		weekStartsOn?: DayOfWeek;
		numberOfMonths?: number;
		today?: Date;
		formatters?: CalendarFormatters;
		/** Replaces the month caption; receives the month and a way to jump to another month. */
		caption?: Snippet<[CalendarCaptionProps]>;
		ref?: HTMLDivElement | null;
	};

	let {
		class: className,
		mode,
		selected = $bindable(),
		onSelect,
		required,
		min = 0,
		max = 0,
		month = $bindable(),
		defaultMonth,
		onMonthChange,
		startMonth,
		endMonth,
		disabled,
		hidden,
		showOutsideDays = true,
		fixedWeeks = false,
		weekStartsOn = 0,
		numberOfMonths = 1,
		today: todayProp,
		formatters,
		caption,
		lang = "en-US",
		ref = $bindable(null),
		...rest
	}: Props = $props();

	interface Modifiers {
		focused: boolean;
		disabled: boolean;
		hidden: boolean;
		outside: boolean;
		today: boolean;
		selected: boolean;
		range_start: boolean;
		range_end: boolean;
		range_middle: boolean;
	}

	const MODIFIER_ORDER: (keyof Modifiers)[] = [
		"focused",
		"disabled",
		"hidden",
		"outside",
		"today",
		"selected",
		"range_start",
		"range_end",
		"range_middle",
	];

	const KEY_MOVES = new Map<string, [FocusMove, FocusMove, 1 | -1]>([
		["ArrowLeft", ["day", "month", -1]],
		["ArrowRight", ["day", "month", 1]],
		["ArrowDown", ["week", "year", 1]],
		["ArrowUp", ["week", "year", -1]],
		["PageUp", ["month", "year", -1]],
		["PageDown", ["month", "year", 1]],
		["Home", ["startOfWeek", "startOfWeek", -1]],
		["End", ["endOfWeek", "endOfWeek", 1]],
	]);

	let focused = $state<CalendarDay | undefined>(undefined);
	let lastFocused = $state<CalendarDay | undefined>(undefined);

	const today = $derived(startOfDay(todayProp ?? new Date()));
	const navStart = $derived(startMonth ? startOfMonth(startMonth) : undefined);
	const navEnd = $derived(endMonth ? endOfMonth(endMonth) : undefined);
	const interactive = $derived(mode !== undefined);

	const firstMonth = $derived.by(() => {
		let initial = month ?? defaultMonth ?? today;
		if (navEnd && differenceInCalendarMonths(navEnd, initial) < numberOfMonths - 1) {
			initial = addMonths(navEnd, -(numberOfMonths - 1));
		}
		if (navStart && differenceInCalendarMonths(initial, navStart) < 0) {
			initial = navStart;
		}
		return startOfMonth(initial);
	});

	const months = $derived.by(() => {
		const display: Date[] = [];
		for (let index = 0; index < numberOfMonths; index++) {
			const next = addMonths(firstMonth, index);
			if (navEnd && next > navEnd) break;
			display.push(next);
		}
		return getMonths(display, weekStartsOn, fixedWeeks, navEnd);
	});

	const previousMonth = $derived(
		navStart && differenceInCalendarMonths(firstMonth, navStart) <= 0
			? undefined
			: addMonths(firstMonth, -1),
	);
	const nextMonth = $derived(
		navEnd && differenceInCalendarMonths(navEnd, firstMonth) < numberOfMonths
			? undefined
			: addMonths(firstMonth, 1),
	);

	const weekdays = $derived.by(() => {
		const start = startOfWeek(today, weekStartsOn);
		return Array.from({ length: 7 }, (_, index) => addDays(start, index));
	});

	function sameDay(a: CalendarDay | undefined, b: CalendarDay): boolean {
		return (
			a !== undefined &&
			isSameDay(a.date, b.date) &&
			isSameMonth(a.displayMonth, b.displayMonth)
		);
	}

	function isSelected(date: Date): boolean {
		if (mode === "single") return selected instanceof Date && isSameDay(selected, date);
		if (mode === "multiple") {
			return Array.isArray(selected) && selected.some((day) => isSameDay(day, date));
		}
		if (mode === "range") {
			return isDateRange(selected) && rangeIncludesDate(selected, date, false);
		}
		return false;
	}

	function modifiersOf(day: CalendarDay): Modifiers {
		const isHidden =
			dateMatches(day.date, hidden) ||
			(navStart !== undefined && day.date < navStart) ||
			(navEnd !== undefined && day.date > navEnd) ||
			(!showOutsideDays && day.outside);
		const range = mode === "range" && isDateRange(selected) ? selected : undefined;
		const complete = range?.from !== undefined && range.to !== undefined;
		return {
			focused: !isHidden && sameDay(focused, day),
			disabled: dateMatches(day.date, disabled),
			hidden: isHidden,
			outside: day.outside,
			today: isSameDay(day.date, today),
			selected: isSelected(day.date),
			range_start: complete && range?.from !== undefined && isSameDay(day.date, range.from),
			range_end: complete && range?.to !== undefined && isSameDay(day.date, range.to),
			range_middle: range !== undefined && rangeIncludesDate(range, day.date, true),
		};
	}

	const grid = $derived(
		months.map((calendarMonth) => ({
			...calendarMonth,
			weeks: calendarMonth.weeks.map((week) => ({
				...week,
				days: week.days.map((day) => ({ day, modifiers: modifiersOf(day) })),
			})),
		})),
	);

	const focusTarget = $derived.by(() => {
		let target: CalendarDay | undefined;
		let priority = -1;
		let firstFocusable: CalendarDay | undefined;
		for (const calendarMonth of grid) {
			for (const week of calendarMonth.weeks) {
				for (const { day, modifiers } of week.days) {
					if (modifiers.disabled || modifiers.hidden || modifiers.outside) continue;
					firstFocusable ??= day;
					if (sameDay(lastFocused, day) && priority < 2) {
						target = day;
						priority = 2;
					} else if (modifiers.selected && priority < 1) {
						target = day;
						priority = 1;
					} else if (modifiers.today && priority < 0) {
						target = day;
						priority = 0;
					}
				}
			}
		}
		return target ?? firstFocusable;
	});

	function isDisplayed(day: CalendarDay): boolean {
		return months.some((calendarMonth) =>
			calendarMonth.weeks.some((week) => week.days.some((shown) => sameDay(day, shown))),
		);
	}

	$effect(() => {
		if (focused && focusTarget && !isDisplayed(focused)) focused = focusTarget;
	});

	function goToMonth(date: Date): void {
		let next = startOfMonth(date);
		if (navStart && next < navStart) next = navStart;
		if (navEnd && next > startOfMonth(navEnd)) next = startOfMonth(navEnd);
		month = next;
		onMonthChange?.(next);
	}

	function select(date: Date): void {
		let next: CalendarSelected;
		if (mode === "single") {
			next =
				!required && selected instanceof Date && isSameDay(selected, date)
					? undefined
					: date;
		} else if (mode === "multiple") {
			const current = Array.isArray(selected) ? selected : [];
			if (current.some((day) => isSameDay(day, date))) {
				if (current.length === min || (required && current.length === 1)) return;
				next = current.filter((day) => !isSameDay(day, date));
			} else {
				next = current.length === max ? [date] : [...current, date];
			}
		} else {
			next = addToRange(
				date,
				isDateRange(selected) ? selected : undefined,
				min,
				max,
				required ?? false,
			);
		}
		if (!onSelect) selected = next;
		onSelect?.(next, date);
	}

	function moveFocus(move: FocusMove, direction: 1 | -1): void {
		if (!focused) return;
		const date = getNextFocus(
			move,
			direction,
			focused.date,
			navStart,
			navEnd,
			weekStartsOn,
			disabled,
			hidden,
		);
		if (!date) return;
		const next: CalendarDay = {
			date,
			displayMonth: startOfMonth(date),
			outside: false,
			iso: isoDate(date),
		};
		if (!isDisplayed(next)) goToMonth(date);
		focused = next;
	}

	function onDayClick(event: MouseEvent, day: CalendarDay, modifiers: Modifiers): void {
		event.preventDefault();
		event.stopPropagation();
		focused = day;
		if (modifiers.disabled) return;
		select(day.date);
	}

	function onDayKeyDown(event: KeyboardEvent): void {
		const entry = KEY_MOVES.get(event.key);
		if (!entry) return;
		event.preventDefault();
		event.stopPropagation();
		const [move, shiftMove, direction] = entry;
		moveFocus(event.shiftKey ? shiftMove : move, direction);
	}

	function onDayBlur(): void {
		lastFocused = focused;
		focused = undefined;
	}

	function dayLabel(date: Date, modifiers: Modifiers): string {
		const label = modifiers.today ? `Today, ${formatFullDate(date)}` : formatFullDate(date);
		return modifiers.selected ? `${label}, selected` : label;
	}

	function dayClass(modifiers: Modifiers): string {
		return ["rdp-day", ...MODIFIER_ORDER.flatMap((key) => (modifiers[key] ? [`rdp-${key}`] : []))].join(" ");
	}

	const formatWeekday = $derived(
		formatters?.formatWeekdayName ??
			((day: Date) => day.toLocaleDateString(undefined, { weekday: "short" }).slice(0, 2)),
	);
	const formatDay = $derived(formatters?.formatDay ?? ((day: Date) => String(day.getDate())));
</script>

{#snippet chevron(d: string)}
	<svg
		viewBox="0 0 16 16"
		fill="none"
		aria-hidden="true"
		class="senly-calendar__chevron rdp-chevron"
		><path
			{d}
			stroke="currentColor"
			stroke-width="1.5"
			stroke-linecap="round"
			stroke-linejoin="round"
		/></svg
	>
{/snippet}

<div
	bind:this={ref}
	class="rdp-root {cn('senly-calendar', className)}"
	{lang}
	data-mode={mode}
	data-slot="calendar"
	data-required={required === undefined ? undefined : String(required)}
	data-multiple-months={numberOfMonths > 1 ? "true" : undefined}
	{...rest}
>
	<div class="rdp-months">
		<nav class="rdp-nav" aria-label="Navigation bar">
			<button
				type="button"
				class="rdp-button_previous"
				tabindex={previousMonth ? undefined : -1}
				aria-disabled={previousMonth ? undefined : "true"}
				aria-label="Go to the Previous Month"
				onclick={() => previousMonth && goToMonth(previousMonth)}
				>{@render chevron("m10 4-4 4 4 4")}</button
			>
			<button
				type="button"
				class="rdp-button_next"
				tabindex={nextMonth ? undefined : -1}
				aria-disabled={nextMonth ? undefined : "true"}
				aria-label="Go to the Next Month"
				onclick={() => nextMonth && goToMonth(nextMonth)}
				>{@render chevron("m6 4 4 4-4 4")}</button
			>
		</nav>
		{#each grid as calendarMonth, displayIndex (isoMonth(calendarMonth.date))}
			<div class="rdp-month">
				{#if caption}
					{@render caption({
						month: calendarMonth.date,
						displayIndex,
						class: "rdp-month_caption",
						startMonth,
						endMonth,
						goToMonth,
					})}
				{:else}
					<div class="rdp-month_caption">
						<span
							><span class="senly-calendar__caption-month"
								>{calendarMonth.date.toLocaleDateString(undefined, { month: "long" })}</span
							> <span class="senly-calendar__caption-year">{calendarMonth.date.getFullYear()}</span
							></span
						>
					</div>
				{/if}
				<table
					role="grid"
					aria-multiselectable={mode === "multiple" || mode === "range"}
					aria-label={formatMonthYear(calendarMonth.date)}
					class="rdp-month_grid"
				>
					<thead aria-hidden="true">
						<tr class="rdp-weekdays">
							{#each weekdays as weekday (weekday.getDay())}
								<th aria-label={LONG_WEEKDAY.format(weekday)} class="rdp-weekday" scope="col"
									>{formatWeekday(weekday)}</th
								>
							{/each}
						</tr>
					</thead>
					<tbody class="rdp-weeks">
						{#each calendarMonth.weeks as week (week.key)}
							<tr class="rdp-week">
								{#each week.days as { day, modifiers } (day.iso)}
									<td
										class={dayClass(modifiers)}
										role="gridcell"
										aria-selected={modifiers.selected ? "true" : undefined}
										aria-label={!interactive && !modifiers.hidden
											? modifiers.today
												? `Today, ${formatFullDate(day.date)}`
												: formatFullDate(day.date)
											: undefined}
										data-day={day.iso}
										data-month={day.outside ? isoMonth(day.date) : undefined}
										data-selected={modifiers.selected ? "true" : undefined}
										data-disabled={modifiers.disabled ? "true" : undefined}
										data-hidden={modifiers.hidden ? "true" : undefined}
										data-outside={day.outside ? "true" : undefined}
										data-focused={modifiers.focused ? "true" : undefined}
										data-today={modifiers.today ? "true" : undefined}
									>
										{#if !modifiers.hidden && interactive}
											<button
												{@attach (node) => {
													if (modifiers.focused) node.focus();
												}}
												class="rdp-day_button"
												type="button"
												disabled={!modifiers.focused && modifiers.disabled}
												aria-disabled={modifiers.focused && modifiers.disabled ? "true" : undefined}
												tabindex={focusTarget && sameDay(focusTarget, day) ? 0 : -1}
												aria-label={dayLabel(day.date, modifiers)}
												onclick={(event) => onDayClick(event, day, modifiers)}
												onfocus={() => (focused = day)}
												onblur={onDayBlur}
												onkeydown={onDayKeyDown}>{formatDay(day.date)}</button
											>
										{:else if !modifiers.hidden}
											{formatDay(day.date)}
										{/if}
									</td>
								{/each}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/each}
	</div>
</div>

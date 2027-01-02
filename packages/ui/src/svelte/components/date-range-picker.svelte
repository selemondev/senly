<script lang="ts" module>
	import type { DateRange } from "./calendar-utils.js";

	export type DateRangeField = "start" | "end";

	export interface DateRangePreset {
		label: string;
		range: (anchor: Date) => DateRange;
	}
</script>

<script lang="ts">
	import { untrack } from "svelte";
	import type { HTMLAttributes } from "svelte/elements";

	import { Button } from "../button.js";
	import Calendar from "./calendar.svelte";
	import type { CalendarSelected } from "./calendar-utils.js";
	import {
		addDays,
		differenceInCalendarDays,
		isSameDay,
		startOfDay,
	} from "./calendar-utils.js";
	import { cn } from "./cn.js";

	type Props = Omit<
		HTMLAttributes<HTMLDivElement>,
		"defaultValue" | "onchange" | "title" | "children"
	> & {
		title?: string;
		startLabel?: string;
		endLabel?: string;
		value?: DateRange;
		defaultValue?: DateRange;
		onChange?: (range: DateRange) => void;
		minDate?: Date;
		presets?: DateRangePreset[];
		locale?: string;
		ref?: HTMLDivElement | null;
	};

	const EMPTY_RANGE: DateRange = { from: undefined, to: undefined };

	function spanPreset(label: string, days: number): DateRangePreset {
		return { label, range: (anchor) => ({ from: anchor, to: addDays(anchor, days) }) };
	}

	const DEFAULT_PRESETS: DateRangePreset[] = [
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

	let {
		class: className,
		title = "Dates",
		startLabel = "Start",
		endLabel = "End",
		value = $bindable(),
		defaultValue,
		onChange,
		minDate,
		presets = DEFAULT_PRESETS,
		locale,
		ref = $bindable(null),
		...rest
	}: Props = $props();

	untrack(() => {
		if (value === undefined) value = defaultValue ?? EMPTY_RANGE;
	});

	const today = startOfDay(new Date());
	const min = $derived(minDate ? startOfDay(minDate) : today);
	const range = $derived(value ?? EMPTY_RANGE);
	const from = $derived(range.from);
	const to = $derived(range.to);

	let active = $state<DateRangeField>(
		untrack(() => (range.from && !range.to ? "end" : "start")),
	);
	let month = $state<Date>(untrack(() => range.from ?? min));

	function commit(next: DateRange): void {
		value = next;
		onChange?.(next);
	}

	function pickDay(day: Date): void {
		if ((from && to) || active === "start" || !from || day <= from) {
			commit({ from: day, to: undefined });
			active = "end";
			return;
		}
		commit({ from, to: day });
		active = "start";
	}

	function clear(): void {
		commit(EMPTY_RANGE);
		active = "start";
	}

	function applyPreset(preset: DateRangePreset): void {
		const next = preset.range(from ?? min);
		commit(next);
		active = "start";
		if (next.from) month = next.from;
	}

	function isSame(a: Date | undefined, b: Date | undefined): boolean {
		return a && b ? isSameDay(a, b) : a === b;
	}

	const days = $derived(from && to ? differenceInCalendarDays(to, from) : 0);
	const status = $derived(
		from && to
			? `${days} day${days === 1 ? "" : "s"}`
			: from
				? `Pick ${endLabel.toLocaleLowerCase(locale)} date`
				: "Add dates",
	);
	const fields = $derived<[DateRangeField, string, Date | undefined][]>([
		["start", startLabel, from],
		["end", endLabel, to],
	]);
</script>

<div
	bind:this={ref}
	data-slot="date-range-picker"
	class={cn("senly-date-range-picker", className)}
	{...rest}
>
	<div class="senly-date-range-picker__header">
		<span class="senly-date-range-picker__title">{title}</span>
		<span
			class="senly-date-range-picker__status"
			data-complete={from && to ? "" : undefined}
			aria-live="polite">{status}</span
		>
	</div>

	<div class="senly-date-range-picker__surface">
		<div class="senly-date-range-picker__fields">
			{#each fields as [field, label, date] (field)}
				<button
					type="button"
					class="senly-date-range-picker__field"
					data-active={active === field ? "" : undefined}
					aria-pressed={active === field ? "true" : "false"}
					onclick={() => (active = field)}
					><span class="senly-date-range-picker__field-label">{label}</span><span
						class="senly-date-range-picker__field-value"
						data-placeholder={date ? undefined : ""}
						>{date
							? date.toLocaleDateString(locale, { month: "short", day: "numeric" })
							: "Add date"}</span
					></button
				>
			{/each}
		</div>

		<Calendar
			mode="range"
			class="senly-date-range-picker__calendar"
			selected={from ? range : undefined}
			onSelect={(_next: CalendarSelected, day: Date) => pickDay(day)}
			bind:month
			startMonth={min}
			disabled={{ before: min }}
			showOutsideDays={false}
			weekStartsOn={1}
		/>
	</div>

	<div class="senly-date-range-picker__footer">
		<div class="senly-date-range-picker__presets">
			{#each presets as preset (preset.label)}
				{const preview = $derived(preset.range(from ?? min))}
				{const selected = $derived(isSame(preview.from, from) && isSame(preview.to, to))}
				<Button
					variant="outline"
					size="sm"
					class="senly-date-range-picker__preset"
					data-selected={selected ? "" : undefined}
					aria-pressed={selected ? "true" : "false"}
					onclick={() => applyPreset(preset)}>{preset.label}</Button
				>
			{/each}
		</div>
		<Button
			variant="ghost"
			size="sm"
			class="senly-date-range-picker__clear"
			disabled={!from}
			onclick={clear}>Clear</Button
		>
	</div>
</div>

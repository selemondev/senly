<script lang="ts">
	import type { ClassValue } from "clsx";

	import { Button } from "../button.js";
	import { Input } from "../input.js";
	import { Popover, PopoverContent, PopoverTrigger } from "../popover.js";
	import {
		Select,
		SelectContent,
		SelectItem,
		SelectTrigger,
		SelectValue,
	} from "../select.js";
	import Calendar from "./calendar.svelte";
	import type { CalendarCaptionProps } from "./calendar.svelte";
	import CalendarGlyph from "./calendar-glyph.svelte";
	import type { CalendarSelected, Matcher } from "./calendar-utils.js";
	import { cn } from "./cn.js";
	import type { DateTimePickerMode, Parts } from "./date-time-parts.js";
	import { bound, dayOf, format, parse, partsOf, typedDay } from "./date-time-parts.js";
	import DateTimeSegment from "./date-time-segment.svelte";
	import Icon from "./icon.svelte";

	interface Props {
		mode?: DateTimePickerMode;
		value?: string;
		onValueChange?: (value: string) => void;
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
		class?: ClassValue;
	}

	let {
		mode = "datetime",
		value = $bindable(""),
		onValueChange,
		id,
		name,
		disabled = false,
		invalid = false,
		placeholder,
		clearable = false,
		min,
		max,
		locale,
		"aria-label": ariaLabel,
		"aria-describedby": ariaDescribedBy,
		class: className,
	}: Props = $props();

	const YEAR_SPAN = 50;
	const uid = $props.id();
	const timeLabelId = `${uid}-time`;
	const valueId = `${uid}-value`;
	const typedId = `${uid}-typed`;

	const parts = $derived(parse(value));
	const minParts = $derived(parse(min));
	const maxParts = $derived(parse(max));

	let open = $state(false);
	let month = $state(new Date());
	let typed = $state<string | null>(null);
	let popupRef = $state<HTMLElement | null>(null);
	let triggerRef = $state<HTMLButtonElement | null>(null);

	const MONTH_ITEMS = Array.from({ length: 12 }, (_, index) => ({
		value: String(index),
		label: new Date(2000, index, 1).toLocaleDateString(undefined, { month: "long" }),
	}));

	function commit(next: Parts): void {
		let result = format(next, mode);
		const lowest = bound(min, mode, "min");
		const highest = bound(max, mode, "max");
		if (lowest && result < lowest) result = lowest;
		if (highest && result > highest) result = highest;
		value = result;
		onValueChange?.(result);
	}

	function clearValue(): void {
		value = "";
		onValueChange?.("");
	}

	function onOpenChange(next: boolean): void {
		if (next) month = dayOf(parts ?? minParts ?? partsOf(new Date()));
		typed = null;
	}

	function onOpenAutoFocus(event: Event): void {
		const day = popupRef?.querySelector<HTMLElement>('.rdp-day_button[tabindex="0"]');
		if (!day) return;
		event.preventDefault();
		day.focus();
	}

	const thisYear = new Date().getFullYear();
	const startMonth = $derived(
		minParts
			? dayOf(minParts)
			: new Date(Math.min(thisYear - YEAR_SPAN, parts?.year ?? thisYear), 0, 1),
	);
	const endMonth = $derived(
		maxParts
			? dayOf(maxParts)
			: new Date(Math.max(thisYear + YEAR_SPAN, parts?.year ?? thisYear), 11, 1),
	);

	function typeDay(text: string): void {
		typed = text;
		const day = typedDay(text);
		if (!day) return;
		const next = { ...day, hour: parts?.hour ?? 0, minute: parts?.minute ?? 0 };
		month = dayOf(next);
		commit(next);
	}

	function selectDay(selected: CalendarSelected): void {
		typed = null;
		if (!(selected instanceof Date)) return;
		commit({ ...partsOf(selected), hour: parts?.hour ?? 0, minute: parts?.minute ?? 0 });
		if (mode === "date") open = false;
	}

	function setTime(field: "hour" | "minute", next: number): void {
		const base = parts ?? { ...partsOf(new Date()), hour: 0, minute: 0 };
		commit({ ...base, [field]: next });
	}

	function now(): void {
		const current = partsOf(new Date());
		month = dayOf(current);
		commit(current);
		if (mode === "date") open = false;
	}

	const display = $derived.by(() => {
		if (!parts) return undefined;
		const date =
			mode === "date"
				? dayOf(parts)
				: new Date(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
		const format: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", year: "numeric" };
		if (mode !== "date") {
			format.hour = "2-digit";
			format.minute = "2-digit";
			format.hourCycle = "h23";
		}
		return date.toLocaleString(locale, format);
	});

	const disabledDays = $derived.by(() => {
		const matchers: Matcher[] = [];
		if (minParts) matchers.push({ before: dayOf(minParts) });
		if (maxParts) matchers.push({ after: dayOf(maxParts) });
		return matchers.length ? matchers : undefined;
	});

	const showClear = $derived(clearable && Boolean(value) && !disabled);
	const typedValue = $derived(typed ?? (parts ? format(parts, "date") : ""));
</script>

{#snippet jumpCaption(caption: CalendarCaptionProps)}
	{const shown = $derived(caption.month)}
	{const first = $derived(caption.startMonth ?? shown)}
	{const last = $derived(caption.endMonth ?? shown)}
	{const years = $derived(Array.from(
		{ length: last.getFullYear() - first.getFullYear() + 1 },
		(_, index) => String(first.getFullYear() + index),
	))}
	{const jump = $derived((year: number, target: number) => {
		const next = new Date(year, target, 1);
		const lowest = new Date(first.getFullYear(), first.getMonth(), 1);
		const highest = new Date(last.getFullYear(), last.getMonth(), 1);
		caption.goToMonth(next < lowest ? lowest : next > highest ? highest : next);
	})}
	<div class={cn(caption.class, "senly-date-time-picker__jump")}>
		<Select
			items={MONTH_ITEMS}
			value={String(shown.getMonth())}
			onValueChange={(next: string) => jump(shown.getFullYear(), Number(next))}
		>
			<SelectTrigger size="sm" aria-label="Month">
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{#each MONTH_ITEMS as item (item.value)}
					<SelectItem value={item.value} label={item.label}>{item.label}</SelectItem>
				{/each}
			</SelectContent>
		</Select>
		<Select
			items={years.map((year) => ({ value: year, label: year }))}
			value={String(shown.getFullYear())}
			onValueChange={(next: string) => jump(Number(next), shown.getMonth())}
		>
			<SelectTrigger size="sm" aria-label="Year">
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{#each years as year (year)}
					<SelectItem value={year} label={year}>{year}</SelectItem>
				{/each}
			</SelectContent>
		</Select>
	</div>
{/snippet}

<div
	data-slot="date-time-picker"
	class={cn("senly-date-time-picker", className)}
	data-clearable={showClear ? "" : undefined}
>
	<Popover bind:open {onOpenChange}>
		<PopoverTrigger bind:ref={triggerRef} {disabled}>
			{#snippet child({ props })}
				<!-- svelte-ignore a11y_role_supports_aria_props_implicit -->
				<button
					{...props}
					type="button"
					{id}
					{name}
					class="senly-date-picker senly-date-time-picker__trigger"
					data-placeholder={display ? undefined : ""}
					data-disabled={disabled ? "" : undefined}
					aria-invalid={invalid ? "true" : undefined}
					aria-label={ariaLabel}
					aria-describedby={ariaDescribedBy ? `${valueId} ${ariaDescribedBy}` : valueId}
					><CalendarGlyph /><span id={valueId} class="senly-date-picker__value"
						>{display ??
							placeholder ??
							(mode === "date" ? "Pick a date" : "Pick a date and time")}</span
					></button
				>
			{/snippet}
		</PopoverTrigger>
		<PopoverContent
			bind:ref={popupRef}
			align="start"
			class="senly-date-picker__popover senly-date-time-picker__popover"
			{onOpenAutoFocus}
		>
			<div class="senly-date-time-picker__typed">
				<label for={typedId} class="senly-date-time-picker__time-label">Date</label>
				<Input
					id={typedId}
					class="senly-date-time-picker__typed-input"
					inputmode="numeric"
					autocomplete="off"
					spellcheck={false}
					placeholder="YYYY-MM-DD"
					value={typedValue}
					aria-invalid={typed !== null && typed !== "" && !typedDay(typed) ? "true" : undefined}
					oninput={(event: Event & { currentTarget: HTMLInputElement }) =>
						typeDay(event.currentTarget.value)}
					onblur={() => (typed = null)}
				/>
			</div>
			<Calendar
				mode="single"
				selected={parts ? dayOf(parts) : undefined}
				onSelect={selectDay}
				bind:month
				{startMonth}
				{endMonth}
				disabled={disabledDays}
				showOutsideDays={false}
				caption={jumpCaption}
			/>
			{#if mode === "datetime"}
				<div class="senly-date-time-picker__time">
					<span id={timeLabelId} class="senly-date-time-picker__time-label">Time</span>
					<div
						role="group"
						aria-labelledby={timeLabelId}
						class="senly-date-time-picker__segments"
					>
						<DateTimeSegment
							label="Hours"
							value={parts?.hour}
							limit={23}
							onCommit={(hour) => setTime("hour", hour)}
						/>
						<span aria-hidden="true" class="senly-date-time-picker__colon">:</span>
						<DateTimeSegment
							label="Minutes"
							value={parts?.minute}
							limit={59}
							onCommit={(minute) => setTime("minute", minute)}
						/>
					</div>
				</div>
			{/if}
			<div class="senly-date-time-picker__footer">
				<Button type="button" variant="ghost" size="sm" onclick={now}
					>{mode === "date" ? "Today" : "Now"}</Button
				>
				<Button type="button" variant="ghost" size="sm" onclick={clearValue}>Clear</Button>
				<Button
					type="button"
					variant="outline"
					size="sm"
					class="senly-date-time-picker__done"
					onclick={() => (open = false)}>Done</Button
				>
			</div>
		</PopoverContent>
	</Popover>
	{#if showClear}
		<Button
			type="button"
			variant="ghost"
			size="icon-xs"
			class="senly-date-time-picker__clear"
			aria-label={mode === "date" ? "Clear date" : "Clear date and time"}
			onclick={() => {
				clearValue();
				triggerRef?.focus();
			}}><Icon name="x" /></Button
		>
	{/if}
</div>

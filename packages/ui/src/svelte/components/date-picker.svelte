<script lang="ts">
	import { untrack } from "svelte";
	import type { HTMLButtonAttributes } from "svelte/elements";

	import { Popover, PopoverContent, PopoverTrigger } from "../popover.js";
	import Calendar from "./calendar.svelte";
	import CalendarGlyph from "./calendar-glyph.svelte";
	import type { CalendarSelected } from "./calendar-utils.js";
	import { startOfDay } from "./calendar-utils.js";
	import { cn } from "./cn.js";

	type Props = Omit<
		HTMLButtonAttributes,
		| "value"
		| "defaultValue"
		| "onchange"
		| "children"
		| "onclick"
		| "onkeydown"
		| "onpointerenter"
		| "onpointerleave"
	> & {
		value?: Date;
		defaultValue?: Date;
		onChange?: (date: Date | undefined) => void;
		minDate?: Date;
		placeholder?: string;
		locale?: string;
		ref?: HTMLButtonElement | null;
	};

	let {
		class: className,
		value = $bindable(),
		defaultValue,
		onChange,
		minDate,
		placeholder = "Pick a date",
		locale,
		disabled,
		ref = $bindable(null),
		...rest
	}: Props = $props();

	untrack(() => {
		if (value === undefined) value = defaultValue;
	});

	let open = $state(false);

	const min = $derived(minDate ? startOfDay(minDate) : undefined);

	function select(next: CalendarSelected): void {
		const date = next instanceof Date ? next : undefined;
		value = date;
		onChange?.(date);
		open = false;
	}
</script>

<Popover bind:open>
	<PopoverTrigger bind:ref {disabled}>
		{#snippet child({ props })}
			<button
				{...rest}
				{...props}
				data-slot="date-picker"
				class={cn("senly-date-picker", className)}
				data-placeholder={value ? undefined : ""}
				data-disabled={disabled ? "" : undefined}
				><CalendarGlyph /><span class="senly-date-picker__value"
					>{value
						? value.toLocaleDateString(locale, {
								month: "short",
								day: "numeric",
								year: "numeric",
							})
						: placeholder}</span
				></button
			>
		{/snippet}
	</PopoverTrigger>
	<PopoverContent align="start" class="senly-date-picker__popover">
		<Calendar
			mode="single"
			selected={value}
			onSelect={select}
			defaultMonth={value ?? min}
			startMonth={min}
			disabled={min ? { before: min } : undefined}
			showOutsideDays={false}
		/>
	</PopoverContent>
</Popover>

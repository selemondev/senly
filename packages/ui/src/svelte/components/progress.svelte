<script lang="ts" module>
	import type { HTMLAttributes } from "svelte/elements";

	export type ProgressProps = Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
		value: number | null;
		min?: number;
		max?: number;
		/** Number format for the accessible value text; defaults to a percentage. */
		format?: Intl.NumberFormatOptions;
		locale?: Intl.LocalesArgument;
		/** Builds `aria-valuetext` from the formatted and raw value. */
		getAriaValueText?: (formattedValue: string, value: number | null) => string;
		ref?: HTMLDivElement | null;
	};
</script>

<script lang="ts">
	import { cn } from "./cn.js";

	let {
		class: className,
		value,
		min = 0,
		max = 100,
		format,
		locale,
		getAriaValueText,
		ref = $bindable(null),
		...rest
	}: ProgressProps = $props();

	const determinate = $derived(value !== null && Number.isFinite(value));
	const clamped = $derived(
		determinate && value !== null ? Math.min(Math.max(value, min), max) : null,
	);
	const percent = $derived.by(() => {
		if (!determinate || value === null) return null;
		const raw = ((value - min) * 100) / (max - min);
		return Math.min(Math.max(Number.isNaN(raw) ? 0 : raw, 0), 100);
	});
	const formatted = $derived.by(() => {
		if (clamped === null || percent === null) return "";
		return format
			? new Intl.NumberFormat(locale, format).format(clamped)
			: new Intl.NumberFormat(locale, { style: "percent" }).format(percent / 100);
	});
	const status = $derived(
		clamped === null ? "indeterminate" : clamped === max ? "complete" : "progressing",
	);
	const stateAttributes = $derived({
		"data-indeterminate": status === "indeterminate" ? "" : undefined,
		"data-progressing": status === "progressing" ? "" : undefined,
		"data-complete": status === "complete" ? "" : undefined,
	});
	const valueText = $derived(
		getAriaValueText
			? getAriaValueText(formatted, value)
			: status === "indeterminate"
				? "indeterminate progress"
				: formatted,
	);
</script>

<div
	bind:this={ref}
	{...stateAttributes}
	aria-valuemax={max}
	aria-valuemin={min}
	aria-valuenow={clamped ?? undefined}
	aria-valuetext={valueText}
	role="progressbar"
	data-slot="progress"
	class={cn("senly-progress", className)}
	{...rest}
>
	<div {...stateAttributes} class="senly-progress__track">
		<div
			{...stateAttributes}
			style={percent === null
				? undefined
				: `inset-inline-start: 0; height: inherit; width: ${percent}%;`}
			class="senly-progress__indicator"
		></div>
	</div>
	<span
		role="presentation"
		style="clip-path: inset(50%); overflow: hidden; white-space: nowrap; border: 0; padding: 0; width: 1px; height: 1px; margin: -1px; position: fixed; top: 0; left: 0;"
		>x</span
	>
</div>

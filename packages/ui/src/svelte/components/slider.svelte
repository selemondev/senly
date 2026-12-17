<script lang="ts" module>
	import type { Slider } from "bits-ui";

	export type SliderProps = Omit<
		Slider.RootProps,
		| "type"
		| "value"
		| "onValueChange"
		| "onValueCommit"
		| "child"
		| "children"
		| "thumbPositioning"
		| "autoSort"
		| "step"
	> & {
		/** A number renders one thumb; an array renders one thumb per value. */
		value?: number | number[];
		onValueChange?: (value: number | number[]) => void;
		onValueCommitted?: (value: number | number[]) => void;
		step?: number;
		name?: string;
	};
</script>

<script lang="ts">
	import { Slider as SliderPrimitive } from "bits-ui";

	import { cn } from "./cn.js";

	let {
		class: className,
		value = $bindable(0),
		onValueChange,
		onValueCommitted,
		min = 0,
		max = 100,
		step = 1,
		disabled = false,
		orientation = "horizontal",
		name,
		ref = $bindable(null),
		...rest
	}: SliderProps = $props();

	const values = $derived(Array.isArray(value) ? value : [value]);
	const parts = $derived({
		"data-orientation": orientation,
		"data-disabled": disabled ? "" : undefined,
	});

	const vertical = $derived(orientation === "vertical");
	const indicatorStyle = $derived.by(() => {
		const range = values.length > 1;
		const start = range ? percent(Math.min(...values)) : 0;
		const end = percent(range ? Math.max(...values) : (values[0] ?? min));
		const edge = vertical ? "bottom" : "inset-inline-start";
		const size = vertical ? "height" : "width";
		return `position: ${vertical ? "absolute" : "relative"}; ${vertical ? "width" : "height"}: inherit; ${edge}: ${range ? `${start}%` : 0}; ${size}: ${end - start}%;`;
	});

	function percent(current: number): number {
		return max === min ? 0 : ((current - min) / (max - min)) * 100;
	}

	function thumbStyle(current: number): string {
		const edge = vertical ? "bottom" : "inset-inline-start";
		const cross = vertical ? "left" : "top";
		const x = vertical || rest.dir !== "rtl" ? -50 : 50;
		return `position: absolute; ${edge}: ${percent(current)}%; ${cross}: 50%; translate: ${x}% ${vertical ? 50 : -50}%;`;
	}

	function toValue(next: number[]): number | number[] {
		return Array.isArray(value) ? next : (next[0] ?? min);
	}

	function setValues(next: number[]) {
		value = toValue(next);
	}
</script>

<SliderPrimitive.Root
	type="multiple"
	bind:value={() => values, setValues}
	bind:ref
	onValueChange={(next) => onValueChange?.(toValue(next))}
	onValueCommit={(next) => onValueCommitted?.(toValue(next))}
	{min}
	{max}
	{step}
	{disabled}
	{orientation}
	thumbPositioning="exact"
	{...rest}
>
	{#snippet child({ props, thumbItems })}
		<div
			{...props}
			role="group"
			data-slot="slider"
			class={cn("senly-slider", className)}
		>
			<div {...parts} class="senly-slider__control">
				<div {...parts} style="position: relative;" class="senly-slider__track">
					<SliderPrimitive.Range>
						{#snippet child({ props: rangeProps })}
							<div
								{...rangeProps}
								{...parts}
								style={indicatorStyle}
								class="senly-slider__indicator"
							></div>
						{/snippet}
					</SliderPrimitive.Range>
					{#each thumbItems as thumb (thumb.index)}
						<SliderPrimitive.Thumb index={thumb.index}>
							{#snippet child({ props: thumbProps })}
								<div
									{...thumbProps}
									{...parts}
									data-index={thumb.index}
									style={thumbStyle(values[thumb.index] ?? thumb.value)}
									class="senly-slider__thumb"
								>
									{#if name}<input
											type="hidden"
											{name}
											value={thumb.value}
										/>{/if}
								</div>
							{/snippet}
						</SliderPrimitive.Thumb>
					{/each}
				</div>
			</div>
		</div>
	{/snippet}
</SliderPrimitive.Root>

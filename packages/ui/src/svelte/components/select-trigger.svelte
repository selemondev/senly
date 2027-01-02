<script lang="ts" module>
	import type { Select as SelectTypes } from "bits-ui";

	export type SelectTriggerProps = Omit<SelectTypes.TriggerProps, "child"> & {
		/** `sm` is 28px, flush with `sm` and `icon-sm` buttons. */
		size?: "default" | "sm";
	};
</script>

<script lang="ts">
	import { Select } from "bits-ui";

	import { cn } from "./cn.js";
	import { getField } from "./field-state.svelte.js";

	let {
		class: className,
		size = "default",
		ref = $bindable(null),
		children,
		...rest
	}: SelectTriggerProps = $props();

	const field = getField();
</script>

<Select.Trigger bind:ref {...rest}>
	{#snippet child({ props })}
		{const open = $derived(props["data-state"] === "open" ? "" : undefined)}
		<button
			{...props}
			role="combobox"
			tabindex={props.disabled ? -1 : 0}
			aria-required={field?.required || undefined}
			data-popup-open={open}
			data-pressed={open}
			data-slot="select-trigger"
			data-size={size}
			class={cn(
				"senly-select-trigger",
				size === "sm" && "senly-select-trigger--size-sm",
				className,
			)}
		>
			{@render children?.()}<span
				aria-hidden="true"
				data-popup-open={open}
				class="senly-select-trigger__icon"
			>
				<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<path
						d="m4 6 4 4 4-4"
						stroke="currentColor"
						stroke-width="1.5"
						stroke-linecap="round"
						stroke-linejoin="round"
					/>
				</svg>
			</span>
		</button>
	{/snippet}
</Select.Trigger>

<script lang="ts">
	import { Select } from "bits-ui";

	import { cn } from "./cn.js";

	type Props = Omit<Select.TriggerProps, "child"> & {
		/** `sm` is 28px, flush with `sm` and `icon-sm` buttons. */
		size?: "default" | "sm";
	};

	let {
		class: className,
		size = "default",
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

<Select.Trigger bind:ref {...rest}>
	{#snippet child({ props })}
		<!-- Base UI marks the open trigger with data-popup-open, which the CSS keys on. bits-ui keeps
		     focus here and moves aria-activedescendant, the select-only combobox pattern, so it
		     takes Base UI's combobox role. -->
		<button
			{...props}
			role="combobox"
			tabindex={props.disabled ? -1 : 0}
			data-popup-open={props["data-state"] === "open" ? "" : undefined}
			data-slot="select-trigger"
			data-size={size}
			class={cn(
				"senly-select-trigger",
				size === "sm" && "senly-select-trigger--size-sm",
				className,
			)}
		>
			{@render children?.()}
			<span aria-hidden="true" class="senly-select-trigger__icon">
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

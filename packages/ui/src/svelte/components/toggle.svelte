<script lang="ts" module>
	import type { Toggle } from "bits-ui";

	import type { ToggleSize, ToggleVariant } from "./toggle-variants.js";

	export type ToggleProps = Omit<Toggle.RootProps, "child"> & {
		variant?: ToggleVariant;
		size?: ToggleSize;
	};
</script>

<script lang="ts">
	import { Toggle as TogglePrimitive } from "bits-ui";

	import { toggleVariants } from "./toggle-variants.js";

	let {
		class: className,
		variant = "default",
		size = "default",
		pressed = $bindable(false),
		ref = $bindable(null),
		children,
		...rest
	}: ToggleProps = $props();
</script>

<TogglePrimitive.Root bind:pressed bind:ref {...rest}>
	{#snippet child({ props })}
		<button
			{...props}
			tabindex={0}
			data-pressed={pressed ? "" : undefined}
			data-slot="toggle"
			class={toggleVariants({ variant, size, class: className })}
		>
			{@render children?.({ pressed })}
		</button>
	{/snippet}
</TogglePrimitive.Root>

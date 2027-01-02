<script lang="ts" module>
	import type { Combobox, WithoutChild } from "bits-ui";

	export type ComboboxContentProps = WithoutChild<Combobox.ContentProps>;
</script>

<script lang="ts">
	import { Combobox as ComboboxPrimitive } from "bits-ui";

	import { cn } from "./cn.js";

	let {
		class: className,
		side = "bottom",
		align = "center",
		sideOffset = 6,
		collisionPadding = 5,
		ref = $bindable(null),
		children,
		...rest
	}: ComboboxContentProps = $props();
</script>

<ComboboxPrimitive.Portal>
	<ComboboxPrimitive.Content
		bind:ref
		{side}
		{align}
		{sideOffset}
		{collisionPadding}
		style="display: block; --anchor-width: var(--bits-floating-anchor-width); --available-width: var(--bits-floating-available-width); --available-height: var(--bits-floating-available-height); --transform-origin: var(--bits-floating-transform-origin);"
		{...rest}
	>
		{#snippet child({ props, wrapperProps, open })}
			{const placement = $derived({
				"data-open": open ? "" : undefined,
				"data-closed": open ? undefined : "",
				"data-side": props["data-side"],
				"data-align": props["data-align"],
			})}
			<div {...wrapperProps} {...placement} role="presentation" class="senly-select__positioner">
				<div
					{...props}
					{...placement}
					role="presentation"
					data-slot="combobox-content"
					class={cn("senly-select", className)}
				>
					{@render children?.()}
				</div>
			</div>
		{/snippet}
	</ComboboxPrimitive.Content>
</ComboboxPrimitive.Portal>

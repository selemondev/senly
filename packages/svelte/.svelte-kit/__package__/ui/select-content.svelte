<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { Select } from "bits-ui";

	import { cn } from "./cn.js";

	type Props = WithoutChild<Select.ContentProps>;

	let {
		class: className,
		side = "bottom",
		align = "start",
		sideOffset = 6,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

<Select.Portal>
	<!-- The CSS reads Base UI's positioner variables; display: block undoes bits-ui's inline flex column. -->
	<Select.Content
		bind:ref
		{side}
		{align}
		{sideOffset}
		style="display: block; --anchor-width: var(--bits-floating-anchor-width); --available-height: var(--bits-floating-available-height); --transform-origin: var(--bits-floating-transform-origin);"
		{...rest}
	>
		{#snippet child({ props, wrapperProps })}
			<div {...wrapperProps} class="senly-select__positioner">
				<div
					{...props}
					data-slot="select-content"
					class={cn("senly-select", className)}
				>
					{@render children?.()}
				</div>
			</div>
		{/snippet}
	</Select.Content>
</Select.Portal>

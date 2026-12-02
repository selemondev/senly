<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { Tooltip } from "bits-ui";

	import { cn } from "./cn.js";
	import { floatingStyle, openState } from "./popup-state.js";

	type Props = WithoutChild<Tooltip.ContentProps>;

	let {
		class: className,
		side = "top",
		align = "center",
		sideOffset = 6,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

<Tooltip.Portal>
	<Tooltip.Content
		bind:ref
		{side}
		{align}
		{sideOffset}
		{...rest}
	>
		{#snippet child({ props, wrapperProps, open })}
			<div
				{...wrapperProps}
				{...openState(open)}
				role="presentation"
				data-side={props["data-side"]}
				data-align={props["data-align"]}
				class="senly-tooltip__positioner"
			>
				<div
					{...props}
					style={floatingStyle(props.style)}
					{...openState(open)}
					data-slot="tooltip-content"
					class={cn("senly-tooltip", className)}
				>
					{@render children?.()}
				</div>
			</div>
		{/snippet}
	</Tooltip.Content>
</Tooltip.Portal>

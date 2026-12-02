<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { Popover } from "bits-ui";

	import { cn } from "./cn.js";
	import { getPopupLabels } from "./popup-labels.svelte.js";
	import { floatingStyle, openState } from "./popup-state.js";

	type Props = WithoutChild<Popover.ContentProps>;

	let {
		class: className,
		side = "bottom",
		align = "center",
		sideOffset = 8,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();

	const labels = getPopupLabels();
</script>

<Popover.Portal>
	<Popover.Content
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
				class="senly-popover__positioner"
			>
				<div
					{...props}
					style={floatingStyle(props.style)}
					{...openState(open)}
					aria-labelledby={labels.titleId}
					aria-describedby={labels.descriptionId}
					data-slot="popover-content"
					class={cn("senly-popover", className)}
				>
					{@render children?.()}
				</div>
			</div>
		{/snippet}
	</Popover.Content>
</Popover.Portal>

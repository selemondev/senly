<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { LinkPreview } from "bits-ui";

	import { cn } from "./cn.js";
	import { floatingStyle, openState } from "./popup-state.js";

	type Props = WithoutChild<LinkPreview.ContentProps>;

	let {
		class: className,
		side = "bottom",
		align = "center",
		sideOffset = 8,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

<LinkPreview.Portal>
	<LinkPreview.Content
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
					data-slot="hover-card-content"
					class={cn("senly-popover", className)}
				>
					{@render children?.()}
				</div>
			</div>
		{/snippet}
	</LinkPreview.Content>
</LinkPreview.Portal>

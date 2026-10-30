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
		collisionPadding = 5,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();

	let keyboardNav = $state(false);

	function onPointerMove(event: PointerEvent) {
		if (
			keyboardNav &&
			event.target instanceof Element &&
			event.target.closest('[data-slot="select-item"]')
		) {
			keyboardNav = false;
		}
	}
</script>

<svelte:document
	onkeydowncapture={() => (keyboardNav = true)}
	onpointerdowncapture={() => (keyboardNav = false)}
	onpointermovecapture={onPointerMove}
/>

<Select.Portal
	><Select.Content
		bind:ref
		{side}
		{align}
		{sideOffset}
		{collisionPadding}
		style="display: block; --anchor-width: var(--bits-floating-anchor-width); --available-width: var(--bits-floating-available-width); --available-height: var(--bits-floating-available-height); --transform-origin: var(--bits-floating-transform-origin);"
		{...rest}
	>
		{#snippet child({ props, wrapperProps })}
			<div {...wrapperProps} class="senly-select__positioner">
				<div
					{...props}
					data-slot="select-content"
					class={cn("senly-select", className)}
					data-keyboard-nav={keyboardNav ? "" : undefined}
				>
					{@render children?.()}
				</div>
			</div>
		{/snippet}
	</Select.Content>
</Select.Portal>

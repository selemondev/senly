<script lang="ts" module>
	import type { WithoutChild } from "bits-ui";
	import type { Select as SelectTypes } from "bits-ui";

	export type SelectContentProps = WithoutChild<SelectTypes.ContentProps>;
</script>

<script lang="ts">
	import { Select } from "bits-ui";

	import { cn } from "./cn.js";

	let {
		class: className,
		side = "bottom",
		align = "start",
		sideOffset = 6,
		collisionPadding = 5,
		ref = $bindable(null),
		children,
		...rest
	}: SelectContentProps = $props();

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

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
		// Base UI's default, so the popup never sits flush with the viewport edge.
		collisionPadding = 5,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
	// The CSS reads Base UI's positioner variables; display: block undoes bits-ui's inline flex column.

	// Mirrors the browser's focus-visible heuristic, which bits-ui's activedescendant focus never triggers:
	// keys switch to keyboard, a press or a pointer moving onto an option switches back.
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

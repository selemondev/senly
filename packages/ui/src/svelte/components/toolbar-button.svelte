<script lang="ts">
	import type { HTMLButtonAttributes } from "svelte/elements";

	import { cn } from "./cn.js";
	import {
		getToolbar,
		getToolbarGroup,
		hasToolbarGroup,
		TOOLBAR_ITEM,
	} from "./toolbar-context.js";

	type Props = HTMLButtonAttributes & {
		/** Keeps a disabled button reachable with the arrow keys, marked with `aria-disabled`. */
		focusableWhenDisabled?: boolean;
		ref?: HTMLButtonElement | null;
	};

	let {
		class: className,
		type = "button",
		disabled = false,
		focusableWhenDisabled = true,
		ref = $bindable(null),
		onclick,
		onkeydown,
		onpointerdown,
		onfocus,
		children,
		...rest
	}: Props = $props();

	const toolbar = getToolbar();
	const group = hasToolbarGroup() ? getToolbarGroup() : undefined;
	const blocked = $derived(
		Boolean(disabled) || toolbar.disabled || (group?.disabled ?? false),
	);
	const softDisabled = $derived(blocked && focusableWhenDisabled);

	function click(event: MouseEvent & { currentTarget: HTMLButtonElement }) {
		if (softDisabled) {
			event.preventDefault();
			return;
		}
		onclick?.(event);
	}

	function pointerDown(
		event: PointerEvent & { currentTarget: HTMLButtonElement },
	) {
		if (softDisabled) {
			event.preventDefault();
			return;
		}
		onpointerdown?.(event);
	}

	function keyDown(event: KeyboardEvent & { currentTarget: HTMLButtonElement }) {
		if (softDisabled && (event.key === "Enter" || event.key === " ")) {
			event.preventDefault();
			return;
		}
		onkeydown?.(event);
	}

	function focus(event: FocusEvent & { currentTarget: HTMLButtonElement }) {
		toolbar.active = event.currentTarget;
		onfocus?.(event);
	}
</script>

<button
	bind:this={ref}
	{type}
	{...{ [TOOLBAR_ITEM]: "" }}
	disabled={blocked && !focusableWhenDisabled ? true : undefined}
	data-disabled={blocked ? "" : undefined}
	data-orientation={toolbar.orientation}
	data-focusable={focusableWhenDisabled ? "" : undefined}
	aria-disabled={focusableWhenDisabled ? (blocked ? "true" : "false") : undefined}
	tabindex={ref !== null && toolbar.active === ref ? 0 : -1}
	data-slot="toolbar-button"
	class={cn("senly-toolbar__button", className)}
	onclick={click}
	onpointerdown={pointerDown}
	onkeydown={keyDown}
	onfocus={focus}
	{...rest}
>
	{@render children?.()}
</button>

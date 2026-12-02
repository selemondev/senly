<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";
	import { setToolbar, TOOLBAR_ITEM } from "./toolbar-context.js";

	type Props = HTMLAttributes<HTMLDivElement> & {
		orientation?: "horizontal" | "vertical";
		disabled?: boolean;
		/** Wraps arrow-key focus from the last item to the first. */
		loopFocus?: boolean;
		ref?: HTMLDivElement | null;
	};

	let {
		class: className,
		orientation = "horizontal",
		disabled = false,
		loopFocus = true,
		ref = $bindable(null),
		onkeydown,
		children,
		...rest
	}: Props = $props();

	let active = $state<HTMLElement | null>(null);
	const toolbar = setToolbar({
		get orientation() {
			return orientation;
		},
		get disabled() {
			return disabled;
		},
		get active() {
			return active;
		},
		set active(element) {
			active = element;
		},
	});

	function items(): HTMLElement[] {
		if (!ref) return [];
		return Array.from(
			ref.querySelectorAll<HTMLElement>(`[${TOOLBAR_ITEM}]:not(:disabled)`),
		);
	}

	$effect(() => {
		if (!toolbar.active || !toolbar.active.isConnected)
			toolbar.active = items()[0] ?? null;
	});

	function move(event: KeyboardEvent & { currentTarget: HTMLDivElement }) {
		onkeydown?.(event);
		if (event.defaultPrevented) return;
		const list = items();
		const current = list.findIndex((item) => item === event.target);
		if (current === -1) return;
		const next = orientation === "horizontal" ? "ArrowRight" : "ArrowDown";
		const previous = orientation === "horizontal" ? "ArrowLeft" : "ArrowUp";
		const last = list.length - 1;
		let target = current;
		if (event.key === next)
			target = current === last ? (loopFocus ? 0 : last) : current + 1;
		else if (event.key === previous)
			target = current === 0 ? (loopFocus ? last : 0) : current - 1;
		else if (event.key === "Home") target = 0;
		else if (event.key === "End") target = last;
		else return;
		event.preventDefault();
		list[target]?.focus();
	}
</script>

<div
	bind:this={ref}
	data-orientation={orientation}
	data-disabled={disabled ? "" : undefined}
	aria-orientation={orientation}
	role="toolbar"
	data-slot="toolbar"
	class={cn("senly-toolbar", className)}
	onkeydown={move}
	{...rest}
>
	{@render children?.()}
</div>

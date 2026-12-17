<script lang="ts" module>
	import type { HTMLAttributes } from "svelte/elements";

	export type InputGroupAddonAlign =
		| "inline-start"
		| "inline-end"
		| "block-start"
		| "block-end";

	export type InputGroupAddonProps = HTMLAttributes<HTMLDivElement> & {
		align?: InputGroupAddonAlign;
		ref?: HTMLDivElement | null;
	};
</script>

<script lang="ts">
	import { cn } from "./cn.js";

	let {
		class: className,
		align = "inline-start",
		onclick,
		ref = $bindable(null),
		children,
		...rest
	}: InputGroupAddonProps = $props();

	function focusControl(event: MouseEvent & { currentTarget: HTMLDivElement }) {
		onclick?.(event);
		if (event.defaultPrevented) return;
		if (event.target instanceof Element && event.target.closest("button")) return;
		event.currentTarget.parentElement
			?.querySelector<HTMLElement>(".senly-input-group__control")
			?.focus();
	}
</script>

<div
	bind:this={ref}
	role="group"
	data-slot="input-group-addon"
	data-align={align}
	class={cn(
		"senly-input-group__addon",
		`senly-input-group__addon--${align}`,
		className,
	)}
	onclick={focusControl}
	{...rest}
>
	{@render children?.()}
</div>

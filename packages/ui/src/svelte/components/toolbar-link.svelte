<script lang="ts">
	import type { HTMLAnchorAttributes } from "svelte/elements";

	import { cn } from "./cn.js";
	import { getToolbar, TOOLBAR_ITEM } from "./toolbar-context.js";

	type Props = HTMLAnchorAttributes & { ref?: HTMLAnchorElement | null };

	let {
		class: className,
		href,
		ref = $bindable(null),
		onfocus,
		children,
		...rest
	}: Props = $props();

	const toolbar = getToolbar();

	function focus(event: FocusEvent & { currentTarget: HTMLAnchorElement }) {
		toolbar.active = event.currentTarget;
		onfocus?.(event);
	}
</script>

<a
	bind:this={ref}
	{href}
	{...{ [TOOLBAR_ITEM]: "" }}
	data-orientation={toolbar.orientation}
	tabindex={ref !== null && toolbar.active === ref ? 0 : -1}
	data-slot="toolbar-link"
	class={cn("senly-toolbar__link", className)}
	onfocus={focus}
	{...rest}
>
	{@render children?.()}
</a>

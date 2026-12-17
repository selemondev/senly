<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";
	import { getToolbar, setToolbarGroup } from "./toolbar-context.js";

	type Props = HTMLAttributes<HTMLDivElement> & {
		disabled?: boolean;
		ref?: HTMLDivElement | null;
	};

	let {
		class: className,
		disabled = false,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();

	const toolbar = getToolbar();
	const blocked = $derived(toolbar.disabled || disabled);
	setToolbarGroup({
		get disabled() {
			return blocked;
		},
	});
</script>

<div
	bind:this={ref}
	data-orientation={toolbar.orientation}
	data-disabled={blocked ? "" : undefined}
	role="group"
	data-slot="toolbar-group"
	class={cn("senly-toolbar__group", className)}
	{...rest}
>
	{@render children?.()}
</div>

<script lang="ts">
	import type { PaneResizerProps } from "paneforge";
	import { PaneResizer } from "paneforge";

	import { cn } from "./cn.js";
	import { useResizableGroup } from "./resizable-context.js";

	type Props = Omit<PaneResizerProps, "child" | "children"> & {
		withHandle?: boolean;
	};

	let {
		class: className,
		withHandle = false,
		ref = $bindable(null),
		...rest
	}: Props = $props();

	const group = useResizableGroup();
	const orientation = $derived(group.orientation());
</script>

<PaneResizer
	bind:ref
	data-slot="resizable-handle"
	aria-orientation={orientation === "horizontal" ? "vertical" : "horizontal"}
	class={cn("senly-resizable__handle", className)}
	{...rest}
>
	{#if withHandle}
		<div class="senly-resizable__grip"></div>
	{/if}
</PaneResizer>

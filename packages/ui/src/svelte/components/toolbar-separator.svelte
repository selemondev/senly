<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";
	import { getToolbar } from "./toolbar-context.js";

	type Props = Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
		ref?: HTMLDivElement | null;
	};

	let { class: className, ref = $bindable(null), ...rest }: Props = $props();

	const toolbar = getToolbar();
	const orientation = $derived(
		toolbar.orientation === "horizontal" ? "vertical" : "horizontal",
	);
</script>

<div
	bind:this={ref}
	data-orientation={orientation}
	role="separator"
	aria-orientation={orientation}
	data-slot="toolbar-separator"
	class={cn("senly-toolbar__separator", className)}
	{...rest}
></div>

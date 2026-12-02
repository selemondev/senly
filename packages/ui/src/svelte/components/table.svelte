<script lang="ts">
	import type { HTMLTableAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = HTMLTableAttributes & {
		density?: "default" | "compact";
		stickyFirstColumn?: boolean;
		stickyLastColumn?: boolean;
		ref?: HTMLTableElement | null;
	};

	let {
		class: className,
		density = "default",
		stickyFirstColumn = false,
		stickyLastColumn = false,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();

	const EDGE_SLACK_PX = 1;

	let container = $state<HTMLDivElement | null>(null);

	$effect(() => {
		const node = container;
		if (node === null) return;
		const update = (): void => {
			const hidden = node.scrollWidth - node.clientWidth;
			const start = Math.abs(node.scrollLeft);
			node.toggleAttribute("data-overflow-start", start > EDGE_SLACK_PX);
			node.toggleAttribute("data-overflow-end", hidden - start > EDGE_SLACK_PX);
		};
		update();
		node.addEventListener("scroll", update, { passive: true });
		const observer = new ResizeObserver(update);
		observer.observe(node);
		if (node.firstElementChild !== null) observer.observe(node.firstElementChild);
		return () => {
			node.removeEventListener("scroll", update);
			observer.disconnect();
		};
	});
</script>

<div bind:this={container} data-slot="table-container" class="senly-table__container">
	<table
		bind:this={ref}
		data-slot="table"
		data-density={density === "compact" ? "compact" : undefined}
		data-sticky-first={stickyFirstColumn ? "" : undefined}
		data-sticky-last={stickyLastColumn ? "" : undefined}
		class={cn("senly-table", className)}
		{...rest}
	>
		{@render children?.()}
	</table>
</div>

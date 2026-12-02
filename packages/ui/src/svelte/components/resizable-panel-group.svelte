<script lang="ts">
	import type { PaneGroupProps } from "paneforge";
	import { PaneGroup } from "paneforge";

	import { cn } from "./cn.js";
	import { setResizableGroup } from "./resizable-context.js";

	type Props = Omit<PaneGroupProps, "direction" | "child"> & {
		orientation?: "horizontal" | "vertical";
	};

	let {
		class: className,
		orientation = "horizontal",
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();

	let size = $state(0);

	setResizableGroup({ orientation: () => orientation, size: () => size });

	$effect(() => {
		const node = ref;
		if (!node) return;
		const measure = (): void => {
			size = orientation === "horizontal" ? node.clientWidth : node.clientHeight;
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(node);
		return () => observer.disconnect();
	});
</script>

<PaneGroup
	bind:ref
	direction={orientation}
	data-slot="resizable-panel-group"
	class={cn("senly-resizable", className)}
	{...rest}
>
	{@render children?.()}
</PaneGroup>

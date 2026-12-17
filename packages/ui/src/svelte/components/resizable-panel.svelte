<script lang="ts">
	import type { PaneProps } from "paneforge";
	import { Pane } from "paneforge";

	import type { PanelSize } from "./resizable-context.js";
	import { toPercent, useResizableGroup } from "./resizable-context.js";

	type Props = Omit<
		PaneProps,
		"child" | "defaultSize" | "minSize" | "maxSize" | "collapsedSize"
	> & {
		/** A number is pixels; a unitless string or "N%" is percent; "Npx" is pixels. */
		defaultSize?: PanelSize;
		minSize?: PanelSize;
		maxSize?: PanelSize;
		collapsedSize?: PanelSize;
	};

	let {
		defaultSize,
		minSize,
		maxSize,
		collapsedSize,
		onResize,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();

	const group = useResizableGroup();

	let current = $state<number | undefined>(undefined);

	const initial = $derived(toPercent(defaultSize, group.size()));

	function trackSize(size: number, previous: number | undefined): void {
		if (group.size() > 0) current = size;
		onResize?.(size, previous);
	}
</script>

<Pane
	bind:ref
	defaultSize={current ?? initial}
	minSize={toPercent(minSize, group.size())}
	maxSize={toPercent(maxSize, group.size())}
	collapsedSize={toPercent(collapsedSize, group.size())}
	onResize={trackSize}
	{...rest}
>
	{@render children?.()}
</Pane>

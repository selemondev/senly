<script lang="ts">
	import ResizableHandle from "../../../src/svelte/components/resizable-handle.svelte";
	import ResizablePanel from "../../../src/svelte/components/resizable-panel.svelte";
	import ResizablePanelGroup from "../../../src/svelte/components/resizable-panel-group.svelte";

	let {
		orientation = "horizontal",
		withHandle = true,
		firstSize = "50%",
		firstMinSize,
		onLayoutChange,
	}: {
		orientation?: "horizontal" | "vertical";
		withHandle?: boolean;
		firstSize?: number | string;
		firstMinSize?: number | string;
		onLayoutChange?: (layout: number[]) => void;
	} = $props();
</script>

<ResizablePanelGroup {orientation} {onLayoutChange}>
	<ResizablePanel defaultSize={firstSize} minSize={firstMinSize}>A</ResizablePanel>
	<ResizableHandle {withHandle} />
	<ResizablePanel>B</ResizablePanel>
</ResizablePanelGroup>

<script lang="ts">
	import Toolbar from "../../../src/svelte/components/toolbar.svelte";
	import ToolbarButton from "../../../src/svelte/components/toolbar-button.svelte";
	import ToolbarGroup from "../../../src/svelte/components/toolbar-group.svelte";
	import ToolbarLink from "../../../src/svelte/components/toolbar-link.svelte";
	import ToolbarSeparator from "../../../src/svelte/components/toolbar-separator.svelte";

	let {
		loopFocus = true,
		onBold,
		onItalic,
	}: { loopFocus?: boolean; onBold?: () => void; onItalic?: () => void } =
		$props();
</script>

<Toolbar aria-label="Format" {loopFocus}>
	<ToolbarGroup>
		<ToolbarButton onclick={onBold}>Bold</ToolbarButton>
		<ToolbarButton disabled onclick={onItalic}>Italic</ToolbarButton>
	</ToolbarGroup>
	<ToolbarSeparator />
	<ToolbarLink href="/docs">Docs</ToolbarLink>
</Toolbar>

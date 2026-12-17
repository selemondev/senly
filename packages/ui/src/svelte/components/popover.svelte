<script lang="ts">
	import { Popover } from "bits-ui";

	import { PopupLabels, setPopupLabels } from "./popup-labels.svelte.js";

	let {
		open = $bindable(false),
		onOpenChange,
		onOpenChangeComplete,
		children,
	}: Popover.RootProps = $props();

	setPopupLabels(new PopupLabels());
</script>

<Popover.Root bind:open {onOpenChange} {onOpenChangeComplete}>
	{@render children?.()}
</Popover.Root>

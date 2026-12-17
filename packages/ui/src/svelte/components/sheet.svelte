<script lang="ts">
	import { Dialog } from "bits-ui";

	let {
		open = $bindable(false),
		onOpenChange,
		onOpenChangeComplete,
		children,
	}: Dialog.RootProps = $props();
</script>

<Dialog.Root bind:open {onOpenChange} {onOpenChangeComplete}>
	{@render children?.()}
</Dialog.Root>

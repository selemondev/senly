<script lang="ts">
	import { AlertDialog } from "bits-ui";

	let {
		open = $bindable(false),
		onOpenChange,
		onOpenChangeComplete,
		children,
	}: AlertDialog.RootProps = $props();
</script>

<AlertDialog.Root bind:open {onOpenChange} {onOpenChangeComplete}>
	{@render children?.()}
</AlertDialog.Root>

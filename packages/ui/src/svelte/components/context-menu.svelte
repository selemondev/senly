<script lang="ts">
	import { ContextMenu } from "bits-ui";

	let {
		open = $bindable(false),
		children,
		...rest
	}: ContextMenu.RootProps = $props();
</script>

<ContextMenu.Root bind:open {...rest}>
	{@render children?.()}
</ContextMenu.Root>

<script lang="ts">
	import { DropdownMenu } from "bits-ui";

	let {
		open = $bindable(false),
		children,
		...rest
	}: DropdownMenu.RootProps = $props();
</script>

<DropdownMenu.Root bind:open {...rest}>
	{@render children?.()}
</DropdownMenu.Root>

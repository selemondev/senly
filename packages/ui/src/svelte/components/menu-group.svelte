<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { DropdownMenu } from "bits-ui";

	type Props = WithoutChild<DropdownMenu.GroupProps> & { part: string };

	let { part, ref = $bindable(null), children, ...rest }: Props = $props();
</script>

<DropdownMenu.Group bind:ref {...rest}>
	{#snippet child({ props })}
		<div {...props} data-slot={part}>{@render children?.()}</div>
	{/snippet}
</DropdownMenu.Group>

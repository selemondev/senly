<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { Select } from "bits-ui";

	type Props = WithoutChild<Select.GroupProps>;

	let { ref = $bindable(null), children, ...rest }: Props = $props();
</script>

<Select.Group bind:ref {...rest}>
	{#snippet child({ props })}
		<div {...props} data-slot="select-group">{@render children?.()}</div>
	{/snippet}
</Select.Group>

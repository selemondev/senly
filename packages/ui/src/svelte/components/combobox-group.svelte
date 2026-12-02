<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { Combobox } from "bits-ui";

	type Props = WithoutChild<Combobox.GroupProps>;

	let { ref = $bindable(null), children, ...rest }: Props = $props();
</script>

<Combobox.Group bind:ref {...rest}>
	{#snippet child({ props })}
		<div {...props} data-slot="combobox-group">{@render children?.()}</div>
	{/snippet}
</Combobox.Group>

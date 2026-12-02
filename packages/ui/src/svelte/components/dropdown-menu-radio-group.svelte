<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { DropdownMenu } from "bits-ui";

	let {
		value = $bindable(""),
		ref = $bindable(null),
		children,
		...rest
	}: WithoutChild<DropdownMenu.RadioGroupProps> = $props();
</script>

<DropdownMenu.RadioGroup bind:value bind:ref {...rest}>
	{#snippet child({ props })}
		<div {...props} data-slot="dropdown-menu-radio-group">
			{@render children?.()}
		</div>
	{/snippet}
</DropdownMenu.RadioGroup>

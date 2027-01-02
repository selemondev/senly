<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { Collapsible } from "bits-ui";

	type Props = WithoutChild<Collapsible.TriggerProps>;

	let { ref = $bindable(null), children, ...rest }: Props = $props();
</script>

<Collapsible.Trigger bind:ref {...rest}>
	{#snippet child({ props })}
		{const open = $derived(props["aria-expanded"] === "true")}
		<button
			{...props}
			tabindex={typeof props.tabindex === "number" ? props.tabindex : 0}
			aria-controls={open ? String(props["aria-controls"]) : undefined}
			data-panel-open={open ? "" : undefined}
			data-slot="collapsible-trigger"
		>
			{@render children?.()}
		</button>
	{/snippet}
</Collapsible.Trigger>

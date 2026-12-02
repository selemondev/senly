<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { Combobox } from "bits-ui";

	import { cn } from "./cn.js";

	type Props = WithoutChild<Combobox.GroupHeadingProps>;

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

<Combobox.GroupHeading bind:ref {...rest}>
	{#snippet child({ props })}
		<div
			{...props}
			aria-hidden="true"
			data-slot="combobox-group-label"
			class={cn("senly-select__label", className)}
		>
			{@render children?.()}
		</div>
	{/snippet}
</Combobox.GroupHeading>

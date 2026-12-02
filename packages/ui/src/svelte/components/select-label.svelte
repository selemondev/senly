<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { Select } from "bits-ui";

	import { cn } from "./cn.js";

	type Props = WithoutChild<Select.GroupHeadingProps>;

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

<Select.GroupHeading bind:ref {...rest}>
	{#snippet child({ props })}
		<div
			{...props}
			aria-hidden="true"
			data-slot="select-label"
			class={cn("senly-select__label", className)}
		>
			{@render children?.()}
		</div>
	{/snippet}
</Select.GroupHeading>

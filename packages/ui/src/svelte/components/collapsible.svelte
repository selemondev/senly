<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { Collapsible } from "bits-ui";

	import { cn } from "./cn.js";

	type Props = WithoutChild<Collapsible.RootProps>;

	let {
		class: className,
		open = $bindable(false),
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

<Collapsible.Root bind:open bind:ref {...rest}>
	{#snippet child({ props })}
		<div
			{...props}
			data-open={open ? "" : undefined}
			data-closed={open ? undefined : ""}
			data-slot="collapsible"
			class={cn("senly-collapsible", className)}
		>
			{@render children?.()}
		</div>
	{/snippet}
</Collapsible.Root>

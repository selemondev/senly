<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { Menubar } from "bits-ui";

	import { cn } from "./cn.js";

	let {
		value = $bindable(""),
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: WithoutChild<Menubar.RootProps> = $props();
</script>

<Menubar.Root bind:value bind:ref {...rest}>
	{#snippet child({ props })}
		<div
			{...props}
			data-orientation="horizontal"
			aria-orientation="horizontal"
			data-slot="menubar"
			class={cn("senly-menubar", className)}
		>
			{@render children?.()}
		</div>
	{/snippet}
</Menubar.Root>

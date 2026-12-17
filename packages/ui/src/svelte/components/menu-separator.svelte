<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { DropdownMenu } from "bits-ui";

	import { cn } from "./cn.js";

	type Props = WithoutChild<DropdownMenu.SeparatorProps> & { part: string };

	let {
		part,
		class: className,
		ref = $bindable(null),
		...rest
	}: Props = $props();
</script>

<DropdownMenu.Separator bind:ref {...rest}>
	{#snippet child({ props })}
		<div
			{...props}
			data-orientation="horizontal"
			aria-orientation="horizontal"
			data-slot={part}
			class={cn("senly-menu__separator", className)}
		></div>
	{/snippet}
</DropdownMenu.Separator>

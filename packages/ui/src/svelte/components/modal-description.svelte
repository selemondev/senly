<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { Dialog } from "bits-ui";

	import { cn } from "./cn.js";

	type Props = WithoutChild<Dialog.DescriptionProps> & {
		part: string;
		base: string;
	};

	let {
		part,
		base,
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

<Dialog.Description bind:ref {...rest}>
	{#snippet child({ props })}
		<p {...props} data-slot={part} class={cn(base, className)}>
			{@render children?.()}
		</p>
	{/snippet}
</Dialog.Description>

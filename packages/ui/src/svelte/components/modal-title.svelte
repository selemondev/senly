<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { Dialog } from "bits-ui";

	import { cn } from "./cn.js";

	type Props = WithoutChild<Dialog.TitleProps> & { part: string; base: string };

	let {
		part,
		base,
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

<Dialog.Title bind:ref {...rest}>
	{#snippet child({ props })}
		<h2
			{...props}
			role={undefined}
			aria-level={undefined}
			data-slot={part}
			class={cn(base, className)}
		>
			{@render children?.()}
		</h2>
	{/snippet}
</Dialog.Title>

<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import type { BadgeVariant } from "./variants.js";
	import { badgeVariants } from "./variants.js";

	type Props = HTMLAttributes<HTMLSpanElement> & {
		variant?: BadgeVariant;
		ref?: HTMLSpanElement | null;
	};

	let {
		class: className,
		variant = "default",
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();
</script>

<span
	bind:this={ref}
	data-slot="badge"
	data-variant={variant}
	class={badgeVariants({ variant, class: className })}
	{...rest}
>
	{@render children?.()}
</span>

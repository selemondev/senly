<script lang="ts" module>
	import type { HTMLAttributes } from "svelte/elements";

	import type { BadgeVariant } from "./variants.js";

	export type BadgeProps = HTMLAttributes<HTMLSpanElement> & {
		variant?: BadgeVariant;
		ref?: HTMLSpanElement | null;
	};
</script>

<script lang="ts">
	import { badgeVariants } from "./variants.js";

	let {
		class: className,
		variant = "default",
		ref = $bindable(null),
		children,
		...rest
	}: BadgeProps = $props();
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

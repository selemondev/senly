<script lang="ts" module>
	import type { HTMLAttributes } from "svelte/elements";

	import type { AlertVariant } from "./alert-variants.js";

	export type AlertProps = HTMLAttributes<HTMLDivElement> & {
		variant?: AlertVariant;
		ref?: HTMLDivElement | null;
	};
</script>

<script lang="ts">
	import { alertVariants } from "./alert-variants.js";

	let {
		class: className,
		variant = "default",
		ref = $bindable(null),
		children,
		...rest
	}: AlertProps = $props();
</script>

<div
	bind:this={ref}
	role="alert"
	data-slot="alert"
	data-variant={variant}
	class={alertVariants({ variant, class: className })}
	{...rest}
>
	{@render children?.()}
</div>

<script lang="ts" module>
	import type { HTMLAttributes } from "svelte/elements";

	export type KbdProps = HTMLAttributes<HTMLElement> & { ref?: HTMLElement | null };
</script>

<script lang="ts">
	import { cn } from "./cn.js";

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: KbdProps = $props();
</script>

<kbd
	bind:this={ref}
	data-slot="kbd"
	class={cn("senly-kbd", className)}
	{...rest}
>
	{@render children?.()}
</kbd>

<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = HTMLAttributes<HTMLElement> & { ref?: HTMLElement | null };

	let { class: className, ref = $bindable(null), children, ...rest }: Props =
		$props();
</script>

<nav
	bind:this={ref}
	aria-label="pagination"
	data-slot="pagination"
	class={cn("senly-pagination", className)}
	{...rest}
>
	{@render children?.()}
</nav>

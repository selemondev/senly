<script lang="ts">
	import type { HTMLLiAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = HTMLLiAttributes & { ref?: HTMLLIElement | null };

	let { class: className, ref = $bindable(null), children, ...rest }: Props =
		$props();
</script>

<li bind:this={ref} data-slot="pagination-item" class={cn("senly-pagination__item", className)} {...rest}>
	{@render children?.()}
</li>

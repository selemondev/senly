<script lang="ts">
	import type { HTMLThAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = HTMLThAttributes & { ref?: HTMLTableCellElement | null };

	let { class: className, ref = $bindable(null), children, ...rest }: Props =
		$props();
</script>

<th bind:this={ref} data-slot="table-head" class={cn("senly-table__head", className)} {...rest}>
	{@render children?.()}
</th>

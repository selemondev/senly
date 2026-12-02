<script lang="ts">
	import type { HTMLTdAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = HTMLTdAttributes & { ref?: HTMLTableCellElement | null };

	let { class: className, ref = $bindable(null), children, ...rest }: Props =
		$props();
</script>

<td bind:this={ref} data-slot="table-cell" class={cn("senly-table__cell", className)} {...rest}>
	{@render children?.()}
</td>

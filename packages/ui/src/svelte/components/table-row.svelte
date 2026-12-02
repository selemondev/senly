<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = HTMLAttributes<HTMLTableRowElement> & { ref?: HTMLTableRowElement | null };

	let { class: className, ref = $bindable(null), children, ...rest }: Props =
		$props();
</script>

<tr bind:this={ref} data-slot="table-row" class={cn("senly-table__row", className)} {...rest}>
	{@render children?.()}
</tr>

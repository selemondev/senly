<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = HTMLAttributes<HTMLTableSectionElement> & { ref?: HTMLTableSectionElement | null };

	let { class: className, ref = $bindable(null), children, ...rest }: Props =
		$props();
</script>

<tfoot bind:this={ref} data-slot="table-footer" class={cn("senly-table__footer", className)} {...rest}>
	{@render children?.()}
</tfoot>

<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = HTMLAttributes<HTMLTableSectionElement> & { ref?: HTMLTableSectionElement | null };

	let { class: className, ref = $bindable(null), children, ...rest }: Props =
		$props();
</script>

<tbody bind:this={ref} data-slot="table-body" class={cn("senly-table__body", className)} {...rest}>
	{@render children?.()}
</tbody>

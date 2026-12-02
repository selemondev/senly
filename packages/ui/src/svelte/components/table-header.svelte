<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = HTMLAttributes<HTMLTableSectionElement> & { ref?: HTMLTableSectionElement | null };

	let { class: className, ref = $bindable(null), children, ...rest }: Props =
		$props();
</script>

<thead bind:this={ref} data-slot="table-header" class={cn("senly-table__header", className)} {...rest}>
	{@render children?.()}
</thead>

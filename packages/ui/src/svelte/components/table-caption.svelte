<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = HTMLAttributes<HTMLElement> & { ref?: HTMLTableCaptionElement | null };

	let { class: className, ref = $bindable(null), children, ...rest }: Props =
		$props();
</script>

<caption bind:this={ref} data-slot="table-caption" class={cn("senly-table__caption", className)} {...rest}>
	{@render children?.()}
</caption>

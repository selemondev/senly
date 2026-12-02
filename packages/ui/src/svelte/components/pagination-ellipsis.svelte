<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = Omit<HTMLAttributes<HTMLSpanElement>, "children"> & {
		ref?: HTMLSpanElement | null;
	};

	let { class: className, ref = $bindable(null), ...rest }: Props = $props();
</script>

<span
	bind:this={ref}
	aria-hidden="true"
	data-slot="pagination-ellipsis"
	class={cn("senly-pagination__ellipsis", className)}
	{...rest}>…</span
>

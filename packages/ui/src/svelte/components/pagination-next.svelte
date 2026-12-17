<script lang="ts">
	import type { HTMLAnchorAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = Omit<HTMLAnchorAttributes, "children"> & {
		ref?: HTMLAnchorElement | null;
	};

	let { class: className, ref = $bindable(null), ...rest }: Props = $props();
</script>

<a
	bind:this={ref}
	aria-label="Go to next page"
	data-slot="pagination-next"
	class={cn("senly-pagination__link", className)}
	{...rest}
	><span>Next</span><svg viewBox="0 0 16 16" fill="none" aria-hidden="true"
		><path
			d="m6 4 4 4-4 4"
			stroke="currentColor"
			stroke-width="1.5"
			stroke-linecap="round"
			stroke-linejoin="round"
		/></svg
	></a
>

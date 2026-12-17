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
	role="presentation"
	aria-hidden="true"
	data-slot="breadcrumb-ellipsis"
	class={cn("senly-breadcrumb__ellipsis", className)}
	{...rest}>…</span
>

<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = HTMLAttributes<HTMLDivElement> & {
		ref?: HTMLDivElement | null;
	};

	let { class: className, ref = $bindable(null), ...rest }: Props = $props();
</script>

<div
	bind:this={ref}
	data-orientation="horizontal"
	role="presentation"
	data-slot="combobox-separator"
	class={cn("senly-select__separator", className)}
	{...rest}
></div>

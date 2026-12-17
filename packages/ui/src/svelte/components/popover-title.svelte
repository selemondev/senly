<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";
	import { getPopupLabels } from "./popup-labels.svelte.js";

	const uid = $props.id();

	let {
		class: className,
		id = uid,
		children,
		...rest
	}: HTMLAttributes<HTMLHeadingElement> = $props();

	const labels = getPopupLabels();

	$effect(() => {
		const own = id ?? undefined;
		labels.titleId = own;
		return () => {
			if (labels.titleId === own) labels.titleId = undefined;
		};
	});
</script>

<h2
	data-slot="popover-title"
	{...rest}
	{id}
	class={cn("senly-popover__title", className)}
>
	{@render children?.()}
</h2>

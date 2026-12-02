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
	}: HTMLAttributes<HTMLParagraphElement> = $props();

	const labels = getPopupLabels();

	$effect(() => {
		const own = id ?? undefined;
		labels.descriptionId = own;
		return () => {
			if (labels.descriptionId === own) labels.descriptionId = undefined;
		};
	});
</script>

<p
	data-slot="popover-description"
	{...rest}
	{id}
	class={cn("senly-popover__description", className)}
>
	{@render children?.()}
</p>

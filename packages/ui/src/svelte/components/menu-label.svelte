<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = HTMLAttributes<HTMLDivElement> & { part: string };

	let { part, class: className, children, ...rest }: Props = $props();
</script>

<div data-slot={part} {...rest} class={cn("senly-menu__label", className)}>
	{@render children?.()}
</div>

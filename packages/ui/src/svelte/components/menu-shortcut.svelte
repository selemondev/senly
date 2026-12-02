<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	type Props = HTMLAttributes<HTMLSpanElement> & { part: string };

	let { part, class: className, children, ...rest }: Props = $props();
</script>

<span data-slot={part} {...rest} class={cn("senly-menu__shortcut", className)}
	>{@render children?.()}</span
>

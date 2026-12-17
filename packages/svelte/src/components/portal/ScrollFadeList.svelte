<script lang="ts" module>
	import type { HTMLAttributes } from "svelte/elements";

	export type ScrollFadeListProps = HTMLAttributes<HTMLDivElement> & {
		maxHeight?: string;
	};
</script>

<script lang="ts">
	import { attachScrollFade } from "@senly/billing-core";

	import { cn } from "@senly/ui/svelte";

	let { maxHeight, class: className, children, ...rest }: ScrollFadeListProps = $props();
</script>

<div
	{...rest}
	class={cn("senly-scroll-fade", className)}
	style:max-height={maxHeight || undefined}
	{@attach attachScrollFade}
>
	{@render children?.()}
</div>

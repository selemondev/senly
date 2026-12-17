<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";

	let {
		class: className,
		children,
		...rest
	}: HTMLAttributes<HTMLDivElement> = $props();
</script>

<div
	data-slot="alert-dialog-footer"
	data-senly-toast-avoid=""
	{...rest}
	class={cn("senly-dialog__footer", className)}
>
	{@render children?.()}
</div>

<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import type { ImageLoadingStatus } from "./avatar-context.js";
	import { setAvatar } from "./avatar-context.js";
	import { cn } from "./cn.js";

	type Props = HTMLAttributes<HTMLSpanElement> & {
		ref?: HTMLSpanElement | null;
	};

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();

	let status = $state<ImageLoadingStatus>("idle");
	setAvatar({
		get status() {
			return status;
		},
		set status(next) {
			status = next;
		},
	});
</script>

<span
	bind:this={ref}
	data-slot="avatar"
	class={cn("senly-avatar", className)}
	{...rest}
>
	{@render children?.()}
</span>

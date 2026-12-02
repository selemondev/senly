<script lang="ts">
	import type { HTMLAttributes } from "svelte/elements";

	import { getAvatar } from "./avatar-context.js";
	import { cn } from "./cn.js";

	type Props = HTMLAttributes<HTMLSpanElement> & {
		/** Milliseconds to wait before showing the fallback. */
		delay?: number;
		ref?: HTMLSpanElement | null;
	};

	let {
		class: className,
		delay,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();

	const avatar = getAvatar();
	let elapsed = $state(false);
	const waited = $derived(delay === undefined || elapsed);

	$effect(() => {
		if (delay === undefined) return;
		elapsed = false;
		const timer = window.setTimeout(() => (elapsed = true), delay);
		return () => window.clearTimeout(timer);
	});
</script>

{#if avatar.status !== "loaded" && waited}
	<span
		bind:this={ref}
		data-slot="avatar-fallback"
		class={cn("senly-avatar__fallback", className)}
		{...rest}
	>
		{@render children?.()}
	</span>
{/if}

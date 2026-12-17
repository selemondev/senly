<script lang="ts">
	import type { HTMLImgAttributes } from "svelte/elements";

	import type { ImageLoadingStatus } from "./avatar-context.js";
	import { getAvatar } from "./avatar-context.js";
	import { cn } from "./cn.js";

	type Props = HTMLImgAttributes & {
		onLoadingStatusChange?: (status: ImageLoadingStatus) => void;
		ref?: HTMLImageElement | null;
	};

	let {
		class: className,
		src,
		crossorigin,
		referrerpolicy,
		onLoadingStatusChange,
		ref = $bindable(null),
		...rest
	}: Props = $props();

	const avatar = getAvatar();

	function update(next: ImageLoadingStatus) {
		avatar.status = next;
		onLoadingStatusChange?.(next);
	}

	$effect(() => {
		if (!src) {
			update("error");
			return;
		}
		let active = true;
		const image = new window.Image();
		image.onload = () => {
			if (active) update("loaded");
		};
		image.onerror = () => {
			if (active) update("error");
		};
		if (referrerpolicy) image.referrerPolicy = referrerpolicy;
		image.crossOrigin = crossorigin ?? null;
		update("loading");
		image.src = src;
		return () => {
			active = false;
		};
	});
</script>

{#if avatar.status === "loaded"}
	<img
		bind:this={ref}
		{src}
		{crossorigin}
		{referrerpolicy}
		data-slot="avatar-image"
		class={cn("senly-avatar__image", className)}
		{...rest}
	/>
{/if}

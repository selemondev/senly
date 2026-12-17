<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { ScrollArea } from "bits-ui";

	import { cn } from "./cn.js";

	type Props = Omit<WithoutChild<ScrollArea.RootProps>, "type">;

	let {
		class: className,
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();

	const SCROLL_END_DELAY_MS = 500;

	let viewport = $state<HTMLElement | null>(null);
	let scrollable = $state(false);
	let scrolling = $state(false);

	$effect(() => {
		const node = viewport;
		if (node === null) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const measure = (): void => {
			scrollable =
				node.scrollHeight > node.clientHeight ||
				node.scrollWidth > node.clientWidth;
		};
		const onScroll = (): void => {
			scrolling = true;
			clearTimeout(timer);
			timer = setTimeout(() => (scrolling = false), SCROLL_END_DELAY_MS);
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(node);
		if (node.firstElementChild !== null) observer.observe(node.firstElementChild);
		node.addEventListener("scroll", onScroll, { passive: true });
		return () => {
			clearTimeout(timer);
			observer.disconnect();
			node.removeEventListener("scroll", onScroll);
		};
	});
</script>

<ScrollArea.Root
	bind:ref
	type="auto"
	role="presentation"
	data-slot="scroll-area"
	class={cn("senly-scroll-area", className)}
	{...rest}
>
	<ScrollArea.Viewport
		bind:ref={viewport}
		data-slot="scroll-area-viewport"
		class="senly-scroll-area__viewport"
		tabindex={scrollable ? 0 : -1}
	>
		{@render children?.()}
	</ScrollArea.Viewport>
	{#each ["vertical", "horizontal"] as const as orientation (orientation)}
		<ScrollArea.Scrollbar
			{orientation}
			class="senly-scroll-area__scrollbar"
			data-scrolling={scrolling ? "" : undefined}
		>
			<ScrollArea.Thumb
				class="senly-scroll-area__thumb"
				data-orientation={orientation}
			/>
		</ScrollArea.Scrollbar>
	{/each}
	<ScrollArea.Corner />
</ScrollArea.Root>

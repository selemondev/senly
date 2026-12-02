<script lang="ts">
	import { Portal } from "bits-ui";
	import type { Snippet } from "svelte";

	import { TOAST_AVOID_ATTRIBUTE, toastLift } from "../../lib/toast-lift.js";
	import ToastItem from "./toast-item.svelte";
	import type { ToastText } from "./toast-store.svelte.js";
	import { deck } from "./toast-store.svelte.js";

	let { children, limit = 3 }: { children?: Snippet; limit?: number } = $props();

	const LIFT_TRIGGERS = ["resize", "scroll", "transitionend", "animationend"];

	let viewport = $state<HTMLDivElement | null>(null);

	const showing = $derived(deck.toasts.length > 0);
	const frontmostHeight = $derived(deck.toasts[0]?.height);
	const placed = $derived.by(() => {
		let visibleIndex = 0;
		let offsetY = 0;
		return deck.toasts.map((toast, index) => {
			const ending = toast.transition === "ending";
			const entry = {
				toast,
				index,
				visibleIndex: ending ? -1 : visibleIndex,
				offsetY,
			};
			offsetY += toast.height;
			if (!ending) visibleIndex += 1;
			return entry;
		});
	});
	const announced = $derived(
		deck.focused ? [] : deck.toasts.filter((toast) => toast.priority === "high"),
	);

	$effect(() => {
		deck.setLimit(limit);
	});

	$effect(() => {
		deck.viewport = viewport;
		return () => {
			deck.viewport = null;
		};
	});

	$effect(() => {
		const node = viewport;
		if (!showing || node === null) return;
		const win = node.ownerDocument.defaultView ?? window;
		const onKeydown = (event: KeyboardEvent) => {
			if (event.key !== "F6" || event.target === node) return;
			event.preventDefault();
			deck.focusViewport();
		};
		const onBlur = (event: FocusEvent) => {
			if (event.target === win) deck.windowBlur();
		};
		const onFocus = (event: FocusEvent) => {
			if (event.relatedTarget) return;
			deck.windowFocus(event.target === win ? null : event.target);
		};
		const onPointerDown = (event: PointerEvent) => {
			if (event.pointerType !== "touch") return;
			if (event.target instanceof Node && node.contains(event.target)) return;
			deck.resume();
			deck.hovering = false;
			deck.focused = false;
		};
		win.addEventListener("keydown", onKeydown);
		win.addEventListener("blur", onBlur, true);
		win.addEventListener("focus", onFocus, true);
		node.ownerDocument.addEventListener("pointerdown", onPointerDown, true);
		return () => {
			win.removeEventListener("keydown", onKeydown);
			win.removeEventListener("blur", onBlur, true);
			win.removeEventListener("focus", onFocus, true);
			node.ownerDocument.removeEventListener("pointerdown", onPointerDown, true);
		};
	});

	$effect(() => {
		const deckNode = viewport;
		if (!showing || deckNode === null) return;
		let frame = 0;
		let layout = "";
		let lift = 0;
		const measure = () => {
			frame = 0;
			const gap = Number.parseFloat(
				getComputedStyle(document.documentElement).fontSize,
			);
			const shift =
				Number.parseFloat(
					getComputedStyle(deckNode).translate.split(" ")[1] ?? "",
				) || 0;
			const { left, right, bottom: shown } = deckNode.getBoundingClientRect();
			const bottom = shown - shift;
			const obstacles = Array.from(
				document.querySelectorAll(`[${TOAST_AVOID_ATTRIBUTE}]`),
			)
				.filter(
					(node) => node.closest('[aria-hidden="true"], [inert]') === null,
				)
				.map((node) => node.getBoundingClientRect());
			const boxes = obstacles
				.map((box) => `${box.left},${box.top},${box.right},${box.bottom}`)
				.join(";");
			if (boxes !== layout) {
				layout = boxes;
				schedule();
			}
			const next = toastLift(
				{ left, right, bottom, top: bottom - deckNode.offsetHeight },
				obstacles,
				gap,
			);
			deckNode.toggleAttribute("data-rising", next > lift);
			lift = next;
			deckNode.style.setProperty("--senly-toast-lift", `${lift}px`);
		};
		const schedule = () => {
			if (frame === 0) frame = requestAnimationFrame(measure);
		};
		const mutations = new MutationObserver(schedule);
		mutations.observe(document.body, {
			subtree: true,
			childList: true,
			characterData: true,
			attributeFilter: [TOAST_AVOID_ATTRIBUTE],
		});
		const resizes = new ResizeObserver(schedule);
		resizes.observe(deckNode);
		for (const type of LIFT_TRIGGERS) {
			window.addEventListener(type, schedule, { capture: true, passive: true });
		}
		measure();
		return () => {
			cancelAnimationFrame(frame);
			mutations.disconnect();
			resizes.disconnect();
			for (const type of LIFT_TRIGGERS) {
				window.removeEventListener(type, schedule, { capture: true });
			}
			deckNode.style.removeProperty("--senly-toast-lift");
			deckNode.removeAttribute("data-rising");
		};
	});

	function onkeydown(event: KeyboardEvent) {
		if (event.key === "Tab" && event.shiftKey && event.target === viewport) {
			event.preventDefault();
			deck.restoreFocus();
		}
	}
</script>

{#snippet text(value: ToastText | undefined)}
	{#if typeof value === "string"}{value}{:else if value !== undefined}{@render value()}{/if}
{/snippet}

<Portal>
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<div
		bind:this={viewport}
		tabindex="-1"
		role="region"
		aria-live="polite"
		aria-atomic="false"
		aria-relevant="additions text"
		aria-label="Notifications"
		data-expanded={deck.expanded ? "" : undefined}
		data-slot="toaster"
		class="senly-toast__viewport"
		style:--toast-frontmost-height={frontmostHeight ? `${frontmostHeight}px` : undefined}
		onmouseenter={() => deck.enter()}
		onmousemove={() => deck.enter()}
		onmouseleave={() => deck.leave()}
		onfocusin={() => deck.focusIn()}
		onfocusout={(event) => deck.focusOut(event.relatedTarget)}
		onclick={() => deck.focusIn()}
		{onkeydown}
	>
		{#each placed as entry (entry.toast.id)}
			<ToastItem
				toast={entry.toast}
				index={entry.index}
				visibleIndex={entry.visibleIndex}
				offsetY={entry.offsetY}
			/>
		{/each}
	</div>
	{#if announced.length > 0}
		<div
			style="position: fixed; top: 0; left: 0; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0;"
		>
			{#each announced as toast (toast.id)}
				<div role="alert" aria-atomic="true">
					<div>{@render text(toast.content.title)}</div>
					<div>{@render text(toast.content.description)}</div>
				</div>
			{/each}
		</div>
	{/if}
</Portal>
{@render children?.()}

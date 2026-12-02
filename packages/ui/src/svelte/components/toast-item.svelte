<script lang="ts">
	import Button from "./button.svelte";
	import type { IconName } from "./icon.svelte";
	import Icon from "./icon.svelte";
	import type {
		ToastItem,
		ToastSwipeDirection,
		ToastText,
		ToastType,
	} from "./toast-store.svelte.js";
	import { deck } from "./toast-store.svelte.js";

	let {
		toast,
		index,
		visibleIndex,
		offsetY,
	}: {
		toast: ToastItem;
		index: number;
		visibleIndex: number;
		offsetY: number;
	} = $props();

	const STATUS_ICONS: Record<ToastType, IconName> = {
		success: "success",
		error: "error",
		warning: "warning",
		info: "info",
		loading: "spinner",
	};
	const SWIPE_DIRECTIONS: ToastSwipeDirection[] = ["down", "right"];
	const SWIPE_THRESHOLD = 40;

	const uid = $props.id();
	const titleId = `${uid}-title`;
	const descriptionId = `${uid}-description`;

	let root = $state<HTMLDivElement | null>(null);
	let content = $state<HTMLDivElement | null>(null);
	let closeFocused = $state(false);
	let swiping = $state(false);
	let swipeDirection = $state<ToastSwipeDirection | undefined>();
	let drag = $state({ x: 0, y: 0 });
	let pointerId: number | null = null;
	let start = { x: 0, y: 0 };

	const ending = $derived(toast.transition === "ending");
	const highPriority = $derived(toast.priority === "high");
	const expanded = $derived(deck.expanded);
	const typeAttr = $derived(toast.type);
	const direction = $derived(toast.swipeDirection ?? swipeDirection);

	function measure() {
		if (root === null) return;
		const previous = root.style.height;
		root.style.height = "auto";
		const height = root.offsetHeight;
		root.style.height = previous;
		deck.measure(toast.id, height);
	}

	$effect(() => {
		deck.register(toast.id, root);
		return () => deck.register(toast.id, null);
	});

	$effect(() => {
		if (toast.transition !== "starting") return;
		measure();
		const frame = requestAnimationFrame(() => deck.settle(toast.id));
		return () => cancelAnimationFrame(frame);
	});

	$effect(() => {
		const node = content;
		if (node === null) return;
		const resizes = new ResizeObserver(measure);
		const mutations = new MutationObserver(measure);
		resizes.observe(node);
		mutations.observe(node, {
			childList: true,
			subtree: true,
			characterData: true,
		});
		return () => {
			resizes.disconnect();
			mutations.disconnect();
		};
	});

	$effect(() => {
		const node = root;
		if (!ending || node === null) return;
		let cancelled = false;
		const frame = requestAnimationFrame(() => {
			const animations = node.getAnimations?.() ?? [];
			Promise.allSettled(animations.map((animation) => animation.finished)).then(
				() => {
					if (!cancelled) deck.remove(toast.id);
				},
			);
		});
		return () => {
			cancelled = true;
			cancelAnimationFrame(frame);
		};
	});

	function damp(delta: number, allowed: boolean): number {
		if (allowed) return delta;
		return Math.sign(delta) * Math.abs(delta) ** 0.5;
	}

	function onpointerdown(event: PointerEvent & { currentTarget: HTMLDivElement }) {
		if (event.button !== 0) return;
		if (event.pointerType === "touch") deck.pause();
		if (
			event.target instanceof Element &&
			event.target.closest('button,a,input,textarea,[role="button"],[data-base-ui-swipe-ignore],[data-swipe-ignore]')
		) {
			return;
		}
		pointerId = event.pointerId;
		start = { x: event.clientX, y: event.clientY };
		drag = { x: 0, y: 0 };
		deck.hovering = true;
		swiping = true;
		event.currentTarget.setPointerCapture?.(event.pointerId);
	}

	function onpointermove(event: PointerEvent) {
		if (event.pointerId !== pointerId) return;
		event.preventDefault();
		const deltaX = event.clientX - start.x;
		const deltaY = event.clientY - start.y;
		const horizontal = Math.abs(deltaX) > Math.abs(deltaY);
		drag = horizontal
			? { x: damp(deltaX, deltaX > 0), y: 0 }
			: { x: 0, y: damp(deltaY, deltaY > 0) };
		swipeDirection = horizontal
			? deltaX > 0
				? "right"
				: undefined
			: deltaY > 0
				? "down"
				: undefined;
	}

	function onpointerend(event: PointerEvent) {
		if (event.pointerId !== pointerId) return;
		pointerId = null;
		swiping = false;
		const dismiss = SWIPE_DIRECTIONS.find(
			(candidate) =>
				(candidate === "down" ? drag.y : drag.x) > SWIPE_THRESHOLD &&
				event.type !== "pointercancel",
		);
		if (dismiss === undefined) {
			drag = { x: 0, y: 0 };
			swipeDirection = undefined;
			return;
		}
		swipeDirection = dismiss;
		deck.close(toast.id, dismiss);
	}

	function onkeydown(event: KeyboardEvent) {
		if (event.key !== "Escape" || root === null) return;
		if (!root.contains(root.ownerDocument.activeElement)) return;
		deck.close(toast.id);
	}

	function runAction() {
		toast.content.action?.onClick();
		deck.close(toast.id);
	}
</script>

{#snippet text(value: ToastText)}
	{#if typeof value === "string"}{value}{:else}{@render value()}{/if}
{/snippet}

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
	bind:this={root}
	role={highPriority ? "alertdialog" : "dialog"}
	tabindex={0}
	aria-modal="false"
	aria-labelledby={toast.content.title === "" ? undefined : titleId}
	aria-describedby={toast.content.description === undefined ? undefined : descriptionId}
	aria-hidden={highPriority && !deck.focused ? "true" : undefined}
	inert={toast.limited ? true : undefined}
	data-type={typeAttr}
	data-expanded={expanded ? "" : undefined}
	data-limited={toast.limited ? "" : undefined}
	data-swiping={swiping ? "" : undefined}
	data-swipe-direction={direction}
	data-starting-style={toast.transition === "starting" ? "" : undefined}
	data-ending-style={ending ? "" : undefined}
	data-slot="toast"
	class="senly-toast"
	style:transition={swiping ? "none" : undefined}
	style:--toast-swipe-movement-x="{drag.x}px"
	style:--toast-swipe-movement-y="{drag.y}px"
	style:--toast-index={ending ? index : visibleIndex}
	style:--toast-offset-y="{offsetY}px"
	style:--toast-height={toast.height ? `${toast.height}px` : undefined}
	{onpointerdown}
	{onpointermove}
	onpointerup={onpointerend}
	onpointercancel={onpointerend}
	{onkeydown}
>
	<div
		bind:this={content}
		data-expanded={expanded ? "" : undefined}
		data-behind={visibleIndex > 0 ? "" : undefined}
		class="senly-toast__content"
	>
		{#if toast.type !== undefined}
			<Icon
				name={STATUS_ICONS[toast.type]}
				data-slot="toast-icon"
				class="senly-toast__icon"
			/>
		{/if}
		<div class="senly-toast__body">
			{#if toast.content.title !== ""}
				<h2 data-type={typeAttr} id={titleId} class="senly-toast__title">
					{@render text(toast.content.title)}
				</h2>
			{/if}
			{#if toast.content.description !== undefined}
				<p data-type={typeAttr} id={descriptionId} class="senly-toast__description">
					{@render text(toast.content.description)}
				</p>
			{/if}
			{#if toast.content.action !== undefined}
				<Button
					variant="outline"
					size="xs"
					data-type={typeAttr}
					class="senly-toast__action"
					onclick={runAction}>{toast.content.action.label}</Button
				>
			{/if}
		</div>
		<button
			type="button"
			data-type={typeAttr}
			tabindex={0}
			aria-hidden={!expanded && !closeFocused ? "true" : "false"}
			aria-label="Close notification"
			title="Close notification"
			class="senly-toast__close"
			onclick={() => deck.close(toast.id)}
			onfocus={() => (closeFocused = true)}
			onblur={() => (closeFocused = false)}
		>
			<Icon name="x" />
		</button>
	</div>
</div>

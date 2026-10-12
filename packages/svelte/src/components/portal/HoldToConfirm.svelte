<script lang="ts" module>
	import type { HTMLAttributes } from "svelte/elements";

	import type { RenderableNode } from "../../internal/RenderNode.svelte";

	export type HoldToConfirmProps = Omit<HTMLAttributes<HTMLSpanElement>, "children" | "onclick"> & {
		label: RenderableNode;
		holdLabel?: RenderableNode;
		onConfirm: () => void;
		onUndo?: () => void;
		tone?: "destructive" | "default";
		durationMs?: number;
		undoMs?: number;
		undoLabel?: RenderableNode;
		/** Read to assistive tech so people know to hold rather than click. */
		hint?: string;
		pendingAnnouncement?: string;
		disabled?: boolean;
	};
</script>

<script lang="ts">
	import { createHoldToConfirm, HOLD_DEFAULTS, type HoldState } from "@senly/billing-core";
	import { onDestroy } from "svelte";

	import RenderNode from "../../internal/RenderNode.svelte";
	import { cn } from "../../ui/cn.js";

	let {
		label,
		holdLabel,
		onConfirm,
		onUndo,
		tone = "default",
		durationMs = HOLD_DEFAULTS.durationMs,
		undoMs = HOLD_DEFAULTS.undoMs,
		undoLabel = HOLD_DEFAULTS.undoLabel,
		hint = HOLD_DEFAULTS.hint,
		pendingAnnouncement = HOLD_DEFAULTS.pendingAnnouncement,
		disabled = false,
		class: className,
		...rest
	}: HoldToConfirmProps = $props();

	const hintId = $props.id();
	let holdState = $state<HoldState>("idle");
	let holdButton = $state<HTMLButtonElement | null>(null);
	let undoButton = $state<HTMLButtonElement | null>(null);
	let restoreFocus = false;

	const machine = createHoldToConfirm({
		durationMs: HOLD_DEFAULTS.durationMs,
		undoMs: HOLD_DEFAULTS.undoMs,
		onConfirm: () => onConfirm(),
		onUndo: () => onUndo?.(),
		onChange: (next) => {
			if (next === "pending") restoreFocus = document.activeElement === holdButton;
			holdState = next;
		},
	});

	$effect.pre(() => {
		machine.configure({ durationMs, undoMs });
	});

	$effect(() => {
		const target = holdState === "pending" ? undoButton : holdButton;
		if (!restoreFocus) return;
		restoreFocus = false;
		target?.focus();
	});

	// A confirmed hold still counts if the surface goes away mid-window.
	onDestroy(() => machine.destroy());

	const held = $derived(holdLabel ?? label);

	function start() {
		if (!disabled) machine.start();
	}

	function stop() {
		machine.stop();
	}

	function undo() {
		restoreFocus = document.activeElement === undoButton;
		machine.undo();
	}

	function onpointerdown(event: PointerEvent & { currentTarget: HTMLButtonElement }) {
		if (event.button !== 0) return;
		event.currentTarget.setPointerCapture(event.pointerId);
		start();
	}

	function onkeydown(event: KeyboardEvent) {
		if (event.key !== " " && event.key !== "Enter") return;
		event.preventDefault();
		if (!event.repeat) start();
	}

	function onkeyup(event: KeyboardEvent) {
		if (event.key !== " " && event.key !== "Enter") return;
		event.preventDefault();
		stop();
	}
</script>

{#snippet sizer()}<span class="senly-hold__sizer" aria-hidden="true"
		><span><RenderNode node={label} /></span><span><RenderNode node={held} /></span><span
			><RenderNode node={undoLabel} /></span
		></span
	>{/snippet}

<span
	{...rest}
	class={cn("senly-hold", className)}
	data-state={holdState}
	data-tone={tone}
	style:--senly-hold-ms={`${durationMs}ms`}
	style:--senly-hold-undo-ms={`${undoMs}ms`}
>
	{#if holdState === "pending"}
		<button bind:this={undoButton} type="button" class="senly-hold__undo" onclick={undo}
			><span class="senly-hold__label"><RenderNode node={undoLabel} /></span>{@render sizer()}<span
				class="senly-hold__timer"
				aria-hidden="true"
			></span></button
		>
	{:else}
		<button
			bind:this={holdButton}
			type="button"
			class="senly-hold__button"
			{disabled}
			aria-describedby={hintId}
			{onpointerdown}
			onpointerup={stop}
			onpointercancel={stop}
			onlostpointercapture={stop}
			{onkeydown}
			{onkeyup}
			onblur={stop}
			oncontextmenu={(event) => event.preventDefault()}
			><span class="senly-hold__label"
				><RenderNode node={holdState === "holding" ? held : label} /></span
			>{@render sizer()}<span class="senly-hold__fill" aria-hidden="true"
				><span class="senly-hold__label"><RenderNode node={held} /></span></span
			></button
		>
	{/if}
	<span id={hintId} class="senly-hold__sr-only">{hint}</span>
	<span class="senly-hold__sr-only" aria-live="polite"
		>{holdState === "pending" ? pendingAnnouncement : ""}</span
	>
</span>

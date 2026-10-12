<script setup lang="ts">
import {
	createHoldToConfirm,
	HOLD_DEFAULTS,
	type HoldState,
} from "@senly/billing-core";
import type { VNodeChild } from "vue";
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from "vue";

import RenderNode from "../../internal/RenderNode";

export type HoldToConfirmProps = {
	label: VNodeChild;
	holdLabel?: VNodeChild;
	tone?: "destructive" | "default";
	durationMs?: number;
	undoMs?: number;
	undoLabel?: VNodeChild;
	/** Read to assistive tech so people know to hold rather than click. */
	hint?: string;
	pendingAnnouncement?: string;
	disabled?: boolean;
};

const props = withDefaults(defineProps<HoldToConfirmProps>(), {
	holdLabel: undefined,
	tone: "default",
	durationMs: HOLD_DEFAULTS.durationMs,
	undoMs: HOLD_DEFAULTS.undoMs,
	undoLabel: HOLD_DEFAULTS.undoLabel,
	hint: HOLD_DEFAULTS.hint,
	pendingAnnouncement: HOLD_DEFAULTS.pendingAnnouncement,
	disabled: false,
});

const emit = defineEmits<{
	confirm: [];
	undo: [];
}>();

const hintId = useId();
const state = ref<HoldState>("idle");
const holdRef = ref<HTMLButtonElement>();
const undoRef = ref<HTMLButtonElement>();
let restoreFocus = false;

const machine = createHoldToConfirm({
	durationMs: props.durationMs,
	undoMs: props.undoMs,
	onConfirm: () => emit("confirm"),
	onUndo: () => emit("undo"),
	onChange: (next) => {
		if (next === "pending")
			restoreFocus = document.activeElement === holdRef.value;
		state.value = next;
		if (!restoreFocus) return;
		restoreFocus = false;
		void nextTick(() =>
			(next === "pending" ? undoRef : holdRef).value?.focus(),
		);
	},
});

watch(
	() => [props.durationMs, props.undoMs] as const,
	([durationMs, undoMs]) => machine.configure({ durationMs, undoMs }),
);

const start = () => {
	if (!props.disabled) machine.start();
};

const stop = () => machine.stop();

const undo = () => {
	restoreFocus = document.activeElement === undoRef.value;
	machine.undo();
};

// Destroying before unmount keeps `emit` live, so a confirmed hold still counts if the surface goes away mid-window.
onBeforeUnmount(() => machine.destroy());

const onPointerDown = (event: PointerEvent) => {
	if (event.button !== 0) return;
	if (event.currentTarget instanceof Element)
		event.currentTarget.setPointerCapture(event.pointerId);
	start();
};

const onKeyDown = (event: KeyboardEvent) => {
	if (event.key !== " " && event.key !== "Enter") return;
	event.preventDefault();
	if (!event.repeat) start();
};

const onKeyUp = (event: KeyboardEvent) => {
	if (event.key !== " " && event.key !== "Enter") return;
	event.preventDefault();
	stop();
};

const held = computed(() => props.holdLabel ?? props.label);
const holdStyle = computed(() => ({
	"--senly-hold-ms": `${props.durationMs}ms`,
	"--senly-hold-undo-ms": `${props.undoMs}ms`,
}));
</script>

<template>
	<span
		class="senly-hold"
		:data-state="state"
		:data-tone="tone"
		:style="holdStyle"
	>
		<button
			v-if="state === 'pending'"
			ref="undoRef"
			type="button"
			class="senly-hold__undo"
			@click="undo"
		>
			<span class="senly-hold__label"><RenderNode :node="undoLabel" /></span>
			<span class="senly-hold__sizer" aria-hidden="true">
				<span><RenderNode :node="label" /></span>
				<span><RenderNode :node="held" /></span>
				<span><RenderNode :node="undoLabel" /></span>
			</span>
			<span class="senly-hold__timer" aria-hidden="true" />
		</button>
		<button
			v-else
			ref="holdRef"
			type="button"
			class="senly-hold__button"
			:disabled="disabled"
			:aria-describedby="hintId"
			@pointerdown="onPointerDown"
			@pointerup="stop"
			@pointercancel="stop"
			@lostpointercapture="stop"
			@keydown="onKeyDown"
			@keyup="onKeyUp"
			@blur="stop"
			@contextmenu.prevent
		>
			<span class="senly-hold__label">
				<RenderNode :node="state === 'holding' ? held : label" />
			</span>
			<span class="senly-hold__sizer" aria-hidden="true">
				<span><RenderNode :node="label" /></span>
				<span><RenderNode :node="held" /></span>
				<span><RenderNode :node="undoLabel" /></span>
			</span>
			<span class="senly-hold__fill" aria-hidden="true">
				<span class="senly-hold__label"><RenderNode :node="held" /></span>
			</span>
		</button>
		<span :id="hintId" class="senly-hold__sr-only">{{ hint }}</span>
		<span class="senly-hold__sr-only" aria-live="polite">{{
			state === "pending" ? pendingAnnouncement : ""
		}}</span>
	</span>
</template>

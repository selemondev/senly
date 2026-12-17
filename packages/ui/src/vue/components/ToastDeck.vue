<script setup lang="ts">
import { injectToastProviderContext, useToastManager } from "reka-ui";
import {
	computed,
	onBeforeUnmount,
	onMounted,
	shallowRef,
	watch,
	watchEffect,
} from "vue";

import { TOAST_AVOID_ATTRIBUTE, toastLift } from "../../lib/toast-lift";
import type { ToastData } from "./toast-store";
import ToastItem from "./ToastItem.vue";
import ToastText from "./ToastText.vue";

const VIEWPORT_PAUSE = "toast.viewportPause";
const VIEWPORT_RESUME = "toast.viewportResume";

const LIFT_TRIGGERS = ["resize", "scroll", "transitionend", "animationend"];

const { toasts } = useToastManager<ToastData>();
const provider = injectToastProviderContext();
const showing = computed(() => toasts.value.length > 0);
const viewport = shallowRef<HTMLElement>();
const highPriority = computed(() =>
	toasts.value.filter((item) => item.open && item.data?.priority === "high"),
);

function deckElement(): HTMLElement | null {
	return viewport.value ?? null;
}

onMounted(() => {
	if (viewport.value) provider.onViewportChange(viewport.value);
});

const pointerOutside = shallowRef(false);
let pressed = false;
let windowBlurred = false;

function pause() {
	if (provider.isClosePausedRef.value) return;
	viewport.value?.dispatchEvent(new CustomEvent(VIEWPORT_PAUSE));
	provider.isClosePausedRef.value = true;
}

function resume() {
	if (!provider.isClosePausedRef.value) return;
	viewport.value?.dispatchEvent(new CustomEvent(VIEWPORT_RESUME));
	provider.isClosePausedRef.value = false;
}

function focusInside(): boolean {
	return viewport.value?.contains(document.activeElement) ?? false;
}

function shouldPause(): boolean {
	return (
		provider.focused.value ||
		pressed ||
		(!provider.disableHoverPause.value &&
			provider.hovering.value &&
			!pointerOutside.value) ||
		(!provider.disableWindowBlurPause.value && windowBlurred)
	);
}

function onPointerMove() {
	pointerOutside.value = false;
	provider.hovering.value = true;
	if (!provider.disableHoverPause.value) pause();
}

function onPointerLeave() {
	pointerOutside.value = true;
	if (!focusInside() && !pressed) resume();
}

function onPointerDown() {
	if (!provider.disableHoverPause.value) return;
	pressed = true;
	pause();
}

function onPointerUp() {
	if (!pressed) return;
	pressed = false;
	if (!shouldPause()) resume();
}

function onFocusIn() {
	provider.focused.value = true;
	pause();
}

function onFocusOut(event: FocusEvent) {
	if (
		event.relatedTarget instanceof Node &&
		viewport.value?.contains(event.relatedTarget)
	)
		return;
	provider.focused.value = false;
	if (!shouldPause()) resume();
}

function onWindowBlur() {
	windowBlurred = true;
	if (!provider.disableWindowBlurPause.value) pause();
}

function onWindowFocus() {
	windowBlurred = false;
	if (showing.value) provider.focused.value = focusInside();
	if (!shouldPause()) resume();
}

function onHotkey(event: KeyboardEvent) {
	if (event.key === "F8" && showing.value) viewport.value?.focus();
}

watch([pointerOutside, provider.closingCount], ([outside, closing]) => {
	if (outside && closing === 0) {
		provider.hovering.value = false;
		pointerOutside.value = false;
	}
});

watch(showing, (value) => {
	if (value) return;
	provider.hovering.value = false;
	provider.focused.value = false;
	pointerOutside.value = false;
});

onMounted(() => {
	window.addEventListener("keydown", onHotkey);
	window.addEventListener("pointerup", onPointerUp);
	window.addEventListener("pointercancel", onPointerUp);
	window.addEventListener("blur", onWindowBlur);
	window.addEventListener("focus", onWindowFocus);
});

onBeforeUnmount(() => {
	window.removeEventListener("keydown", onHotkey);
	window.removeEventListener("pointerup", onPointerUp);
	window.removeEventListener("pointercancel", onPointerUp);
	window.removeEventListener("blur", onWindowBlur);
	window.removeEventListener("focus", onWindowFocus);
});

const frontmost = computed(() => ({
	"--toast-frontmost-height": provider.frontmostHeight.value
		? `${provider.frontmostHeight.value}px`
		: undefined,
}));

const visuallyHidden = {
	position: "fixed",
	top: "0",
	left: "0",
	width: "1px",
	height: "1px",
	margin: "-1px",
	padding: "0",
	border: "0",
	overflow: "hidden",
	clip: "rect(0 0 0 0)",
	whiteSpace: "nowrap",
} as const;

watchEffect(
	(onCleanup) => {
		const deck = deckElement();
		if (!showing.value || deck === null) return;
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
					getComputedStyle(deck).translate.split(" ")[1] ?? "",
				) || 0;
			const { left, right, bottom: shown } = deck.getBoundingClientRect();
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
				{ left, right, bottom, top: bottom - deck.offsetHeight },
				obstacles,
				gap,
			);
			deck.toggleAttribute("data-rising", next > lift);
			lift = next;
			deck.style.setProperty("--senly-toast-lift", `${lift}px`);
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
		resizes.observe(deck);
		for (const type of LIFT_TRIGGERS) {
			window.addEventListener(type, schedule, { capture: true, passive: true });
		}
		measure();
		onCleanup(() => {
			cancelAnimationFrame(frame);
			mutations.disconnect();
			resizes.disconnect();
			for (const type of LIFT_TRIGGERS) {
				window.removeEventListener(type, schedule, { capture: true });
			}
			deck.style.removeProperty("--senly-toast-lift");
			deck.removeAttribute("data-rising");
		});
	},
	{ flush: "post" },
);
</script>

<template>
	<div
		ref="viewport"
		tabindex="-1"
		role="region"
		aria-live="polite"
		aria-atomic="false"
		aria-relevant="additions text"
		aria-label="Notifications"
		data-slot="toaster"
		class="senly-toast__viewport"
		:data-expanded="provider.expanded.value ? '' : undefined"
		:style="frontmost"
		@pointermove="onPointerMove"
		@pointerleave="onPointerLeave"
		@pointerdown="onPointerDown"
		@focusin="onFocusIn"
		@focusout="onFocusOut"
	/>
	<div
		v-if="!provider.focused.value && highPriority.length > 0"
		:style="visuallyHidden"
	>
		<div
			v-for="item in highPriority"
			:key="item.id"
			role="alert"
			aria-atomic="true"
		>
			<div><ToastText :node="item.data?.title" /></div>
			<div><ToastText :node="item.data?.description" /></div>
		</div>
	</div>
	<div hidden>
		<ToastItem v-for="item in toasts" :key="item.id" :toast="item" />
	</div>
</template>

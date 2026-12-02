<script setup lang="ts">
import { injectNavigationMenuContext, NavigationMenuViewport } from "reka-ui";
import {
	computed,
	nextTick,
	onBeforeUnmount,
	onMounted,
	shallowRef,
	watch,
} from "vue";

import { usePopupState } from "./popup-state";

const menu = injectNavigationMenuContext();
const open = computed(() => menu.modelValue.value !== "");
const popup = shallowRef<HTMLElement>();
const { attrs, forceMount } = usePopupState(open, () => popup.value ?? null);
const position = shallowRef({ top: 0, left: 0 });
const size = shallowRef<{ width: number; height: number }>();

let frame = 0;
let resizes: ResizeObserver | undefined;

const place = () => {
	frame = 0;
	const trigger = menu.activeTrigger.value;
	if (trigger !== undefined) {
		const rect = trigger.getBoundingClientRect();
		position.value = { top: rect.bottom + 8, left: rect.left };
	}
	const content =
		menu.viewport.value?.querySelector<HTMLElement>("[data-state=open]");
	if (content) {
		size.value = { width: content.offsetWidth, height: content.offsetHeight };
	}
};

const schedule = () => {
	if (frame === 0) frame = requestAnimationFrame(place);
};

watch(
	[menu.modelValue, menu.viewport],
	() => {
		void nextTick(() => {
			resizes?.disconnect();
			const content =
				menu.viewport.value?.querySelector<HTMLElement>("[data-state=open]");
			if (content) resizes?.observe(content);
			schedule();
		});
	},
	{ flush: "post" },
);

onMounted(() => {
	resizes = new ResizeObserver(schedule);
	window.addEventListener("resize", schedule, { passive: true });
	window.addEventListener("scroll", schedule, { capture: true, passive: true });
});

onBeforeUnmount(() => {
	cancelAnimationFrame(frame);
	resizes?.disconnect();
	window.removeEventListener("resize", schedule);
	window.removeEventListener("scroll", schedule, { capture: true });
});

const popupStyle = computed(() => ({
	"--popup-width": size.value ? `${size.value.width}px` : undefined,
	"--popup-height": size.value ? `${size.value.height}px` : undefined,
}));
</script>

<template>
	<Teleport to="body">
		<div
			v-if="open || forceMount"
			class="senly-nav-menu__positioner"
			:style="{
				position: 'fixed',
				top: `${position.top}px`,
				left: `${position.left}px`,
			}"
		>
			<div
				ref="popup"
				class="senly-nav-menu__popup"
				:style="popupStyle"
				v-bind="attrs"
			>
				<NavigationMenuViewport
					class="senly-nav-menu__viewport"
					:force-mount="forceMount"
				/>
			</div>
		</div>
	</Teleport>
</template>

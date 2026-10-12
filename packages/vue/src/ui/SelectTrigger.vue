<script setup lang="ts">
import type { SelectTriggerProps as RekaSelectTriggerProps } from "reka-ui";
import {
	injectSelectRootContext,
	SelectIcon,
	SelectTrigger,
	useForwardProps,
} from "reka-ui";
import { computed } from "vue";

export interface SelectTriggerProps extends RekaSelectTriggerProps {
	/** `sm` is 28px, flush with `sm` and `icon-sm` buttons. */
	size?: "default" | "sm";
}

const props = withDefaults(defineProps<SelectTriggerProps>(), {
	size: "default",
});
const forwarded = useForwardProps(
	computed(() => {
		const { size: _size, ...rest } = props;
		return rest;
	}),
);
const root = injectSelectRootContext();
</script>

<template>
	<SelectTrigger
		v-bind="forwarded"
		aria-haspopup="listbox"
		data-slot="select-trigger"
		:data-size="size"
		:data-popup-open="root.open.value ? '' : undefined"
		:data-pressed="root.open.value ? '' : undefined"
		:class="[
			'senly-select-trigger',
			size === 'sm' && 'senly-select-trigger--size-sm',
		]"
	>
		<slot />
		<SelectIcon
			class="senly-select-trigger__icon"
			:data-popup-open="root.open.value ? '' : undefined"
		>
			<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
				<path
					d="m4 6 4 4 4-4"
					stroke="currentColor"
					stroke-width="1.5"
					stroke-linecap="round"
					stroke-linejoin="round"
				/>
			</svg>
		</SelectIcon>
	</SelectTrigger>
</template>

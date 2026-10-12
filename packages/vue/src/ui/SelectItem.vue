<script setup lang="ts">
import type { SelectItemEmits, SelectItemProps } from "reka-ui";
import {
	SelectItem,
	SelectItemIndicator,
	SelectItemText,
	useForwardPropsEmits,
} from "reka-ui";

const props = defineProps<SelectItemProps>();
const emits = defineEmits<SelectItemEmits>();
const forwarded = useForwardPropsEmits(props, emits);
</script>

<template>
	<SelectItem v-slot="{ selected }" v-bind="forwarded" as-child>
		<div
			data-slot="select-item"
			:data-selected="selected ? '' : undefined"
			class="senly-select__item"
		>
			<SelectItemIndicator
				class="senly-select__item-indicator"
				:data-selected="selected ? '' : undefined"
			>
				<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<path
						d="M13 4.5 6.5 11 3.5 8"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
					/>
				</svg>
			</SelectItemIndicator>
			<SelectItemText as="div">
				<slot />
			</SelectItemText>
		</div>
	</SelectItem>
</template>

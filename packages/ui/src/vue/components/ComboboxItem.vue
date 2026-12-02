<script setup lang="ts">
import type { ComboboxItemEmits, ComboboxItemProps } from "reka-ui";
import {
	ComboboxItem,
	ComboboxItemIndicator,
	useForwardPropsEmits,
} from "reka-ui";

import { CheckIcon } from "./icons";

const props = defineProps<ComboboxItemProps>();
const emits = defineEmits<ComboboxItemEmits>();
const forwarded = useForwardPropsEmits(props, emits);
</script>

<template>
	<ComboboxItem v-slot="{ selected }" v-bind="forwarded" as-child>
		<div
			data-slot="combobox-item"
			:data-selected="selected ? '' : undefined"
			class="senly-select__item"
		>
			<ComboboxItemIndicator
				class="senly-select__item-indicator"
				:data-selected="selected ? '' : undefined"
			>
				<CheckIcon />
			</ComboboxItemIndicator>
			<slot />
		</div>
	</ComboboxItem>
</template>

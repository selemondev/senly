<script setup lang="ts">
import type { RadioGroupItemProps } from "reka-ui";
import { RadioGroupIndicator, RadioGroupItem, useForwardProps } from "reka-ui";
import { computed, useTemplateRef } from "vue";

import {
	cancelLabelActivation,
	forwardChange,
	useChoiceLabel,
} from "./choice-input";

defineOptions({ inheritAttrs: false });

const props = defineProps<RadioGroupItemProps>();
const forwarded = useForwardProps(
	computed(() => {
		const { id: _id, ...rest } = props;
		return rest;
	}),
);
const input = useTemplateRef<HTMLInputElement>("input");
const labelledBy = useChoiceLabel(input);

function onSpace(event: KeyboardEvent) {
	if (event.currentTarget instanceof HTMLElement) event.currentTarget.click();
}
</script>

<template>
	<RadioGroupItem
		v-slot="{ checked, disabled }"
		v-bind="{ ...$attrs, ...forwarded }"
		as="span"
		as-child
	>
		<span
			data-slot="radio-group-item"
			:disabled="undefined"
			:aria-labelledby="labelledBy"
			:aria-disabled="disabled ? 'true' : undefined"
			:data-disabled="disabled ? '' : undefined"
			:data-checked="checked ? '' : undefined"
			:data-unchecked="checked ? undefined : ''"
			class="senly-radio"
			@click="cancelLabelActivation"
			@keydown.space.prevent="onSpace"
		>
			<RadioGroupIndicator data-checked="" class="senly-radio__indicator" />
		</span>
		<input
			ref="input"
			type="radio"
			hidden
			:id="id"
			:checked="checked"
			:disabled="disabled || undefined"
			@change="forwardChange"
		/>
	</RadioGroupItem>
</template>

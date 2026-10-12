<script setup lang="ts">
import type { VNodeChild } from "vue";

import RenderNode from "../../internal/RenderNode";
import { resyncInput } from "./controllable";

const props = defineProps<{
	inputId: string;
	label: VNodeChild;
	value: string;
	type?: string;
	inputMode?: "email" | "tel" | "text";
	autoComplete: string;
	placeholder?: string;
	disabled: boolean;
	message: string | null;
}>();

const emit = defineEmits<{ input: [value: string] }>();

function onInput(event: Event) {
	if (!(event.target instanceof HTMLInputElement)) return;
	emit("input", event.target.value);
	void resyncInput(event.target, () => props.value);
}
</script>

<template>
	<div class="senly-checkout__field">
		<label :for="inputId" class="senly-checkout__label">
			<RenderNode :node="label" />
		</label>
		<input
			:id="inputId"
			:type="type ?? 'text'"
			:inputmode="inputMode"
			:autocomplete="autoComplete"
			:placeholder="placeholder"
			:spellcheck="type === 'email' ? false : undefined"
			class="senly-checkout__input"
			:value="value"
			:disabled="disabled"
			:aria-invalid="message ? true : undefined"
			:aria-describedby="message ? `${inputId}-error` : undefined"
			@input="onInput"
		/>
		<p
			v-if="message"
			:id="`${inputId}-error`"
			class="senly-checkout__field-error"
		>
			{{ message }}
		</p>
	</div>
</template>

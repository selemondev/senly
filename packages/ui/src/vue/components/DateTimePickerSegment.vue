<script setup lang="ts">
import { computed, shallowRef } from "vue";

import { pad } from "./date-time-picker";
import Input from "./Input.vue";

const props = defineProps<{
	label: string;
	value: number | undefined;
	limit: number;
	disabled?: boolean;
}>();
const emit = defineEmits<{ commit: [value: number] }>();

const draft = shallowRef<string | null>(null);
const shown = computed(
	() => draft.value ?? (props.value === undefined ? "" : pad(props.value)),
);

function onKeydown(event: KeyboardEvent) {
	if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
	event.preventDefault();
	const delta = event.key === "ArrowUp" ? 1 : -1;
	draft.value = null;
	emit(
		"commit",
		((props.value ?? 0) + delta + props.limit + 1) % (props.limit + 1),
	);
}

function onInput(event: Event) {
	if (!(event.target instanceof HTMLInputElement)) return;
	const digits = event.target.value.replace(/\D/g, "").slice(0, 2);
	event.target.value = digits;
	draft.value = digits;
	const number = Number(digits);
	if (digits !== "" && number <= props.limit) emit("commit", number);
}
</script>

<template>
	<Input
		class="senly-date-time-picker__segment"
		:aria-label="label"
		inputmode="numeric"
		autocomplete="off"
		maxlength="2"
		placeholder="00"
		:disabled="disabled"
		:model-value="shown"
		@keydown="onKeydown"
		@input="onInput"
		@blur="draft = null"
	/>
</template>

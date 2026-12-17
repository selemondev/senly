<script setup lang="ts">
import { computed, ref } from "vue";

export interface InputOTPProps {
	length?: number;
	inputMode?: "numeric" | "text";
	disabled?: boolean;
}

const props = withDefaults(defineProps<InputOTPProps>(), {
	length: 6,
	inputMode: "numeric",
});
const model = defineModel<string>({ default: "" });
const slots = ref<HTMLInputElement[]>([]);
const chars = computed(() =>
	Array.from({ length: props.length }, (_, index) => model.value[index] ?? ""),
);

function focusSlot(index: number) {
	slots.value[index]?.focus();
}

function setChar(index: number, event: Event) {
	if (!(event.target instanceof HTMLInputElement)) return;
	const raw = event.target.value;
	const next = chars.value.slice();
	next[index] = raw.slice(-1);
	model.value = next.join("").slice(0, props.length);
	event.target.value = next[index] ?? "";
	if (raw && index < props.length - 1) focusSlot(index + 1);
}

function onKeydown(index: number, event: KeyboardEvent) {
	if (event.key === "Backspace" && !chars.value[index] && index > 0) {
		focusSlot(index - 1);
	} else if (event.key === "ArrowLeft" && index > 0) {
		focusSlot(index - 1);
	} else if (event.key === "ArrowRight" && index < props.length - 1) {
		focusSlot(index + 1);
	}
}

function onPaste(event: ClipboardEvent) {
	event.preventDefault();
	const text = (event.clipboardData?.getData("text") ?? "")
		.replace(/\s/g, "")
		.slice(0, props.length);
	model.value = text;
	focusSlot(Math.min(text.length, props.length - 1));
}

function onFocus(event: FocusEvent) {
	if (event.target instanceof HTMLInputElement) event.target.select();
}
</script>

<template>
	<div data-slot="input-otp" class="senly-otp">
		<input
			v-for="(char, index) in chars"
			:key="index"
			ref="slots"
			:value="char"
			:inputmode="inputMode"
			maxlength="1"
			:disabled="disabled"
			:autocomplete="index === 0 ? 'one-time-code' : 'off'"
			data-slot="input-otp-slot"
			class="senly-otp__slot"
			:aria-label="`Digit ${index + 1}`"
			@input="setChar(index, $event)"
			@keydown="onKeydown(index, $event)"
			@paste="onPaste"
			@focus="onFocus"
		/>
	</div>
</template>

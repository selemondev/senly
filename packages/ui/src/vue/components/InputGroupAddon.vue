<script setup lang="ts">
export interface InputGroupAddonProps {
	align?: "inline-start" | "inline-end" | "block-start" | "block-end";
}

withDefaults(defineProps<InputGroupAddonProps>(), { align: "inline-start" });
const emit = defineEmits<{ click: [event: MouseEvent] }>();

function onClick(event: MouseEvent) {
	emit("click", event);
	if (event.defaultPrevented) return;
	if (event.target instanceof Element && event.target.closest("button")) return;
	if (!(event.currentTarget instanceof HTMLElement)) return;
	event.currentTarget.parentElement
		?.querySelector<HTMLElement>(".senly-input-group__control")
		?.focus();
}
</script>

<template>
	<div
		role="group"
		data-slot="input-group-addon"
		:data-align="align"
		:class="['senly-input-group__addon', `senly-input-group__addon--${align}`]"
		@click="onClick"
	>
		<slot />
	</div>
</template>

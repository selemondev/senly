<script setup lang="ts">
import { CollapsibleRoot } from "reka-ui";
import { computed, shallowRef } from "vue";

export interface CollapsibleProps {
	open?: boolean;
	defaultOpen?: boolean;
	disabled?: boolean;
}

const props = withDefaults(defineProps<CollapsibleProps>(), {
	open: undefined,
	defaultOpen: false,
	disabled: false,
});
const emit = defineEmits<{ "update:open": [open: boolean] }>();

const local = shallowRef(props.defaultOpen);
const isOpen = computed(() => props.open ?? local.value);

function change(next: boolean) {
	local.value = next;
	emit("update:open", next);
}
</script>

<template>
	<CollapsibleRoot
		:open="isOpen"
		:disabled="disabled"
		:data-open="isOpen ? '' : undefined"
		:data-closed="isOpen ? undefined : ''"
		data-slot="collapsible"
		class="senly-collapsible"
		@update:open="change"
	>
		<slot />
	</CollapsibleRoot>
</template>

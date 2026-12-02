<script setup lang="ts">
import { computed, provide, shallowRef } from "vue";

import { sidebarKey } from "./sidebar-context";

export interface SidebarProviderProps {
	defaultOpen?: boolean;
	open?: boolean;
}

const props = withDefaults(defineProps<SidebarProviderProps>(), {
	defaultOpen: true,
	open: undefined,
});
const emit = defineEmits<{ "update:open": [open: boolean] }>();

const local = shallowRef(props.defaultOpen);
const open = computed(() => props.open ?? local.value);

function setOpen(next: boolean) {
	if (props.open === undefined) local.value = next;
	emit("update:open", next);
}

provide(sidebarKey, { open, setOpen, toggle: () => setOpen(!open.value) });
</script>

<template>
	<div
		data-slot="sidebar-provider"
		:data-state="open ? 'expanded' : 'collapsed'"
		class="senly-sidebar-provider"
	>
		<slot />
	</div>
</template>

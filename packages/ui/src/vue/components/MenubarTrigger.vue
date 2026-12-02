<script setup lang="ts">
import type { MenubarTriggerProps } from "reka-ui";
import {
	injectMenubarMenuContext,
	injectMenubarRootContext,
	MenubarTrigger,
	useForwardProps,
} from "reka-ui";
import { computed } from "vue";

const props = defineProps<MenubarTriggerProps>();
const forwarded = useForwardProps(props);
const bar = injectMenubarRootContext();
const menu = injectMenubarMenuContext();
const open = computed(() => bar.modelValue.value === menu.value);
</script>

<template>
	<MenubarTrigger
		v-bind="forwarded"
		data-slot="menubar-trigger"
		:data-popup-open="open ? '' : undefined"
		class="senly-menubar__trigger"
	>
		<slot />
	</MenubarTrigger>
</template>

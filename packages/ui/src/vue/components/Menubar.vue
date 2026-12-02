<script setup lang="ts">
import type { MenubarRootProps } from "reka-ui";
import { MenubarRoot, useForwardProps } from "reka-ui";

export type MenubarProps = MenubarRootProps;

const props = defineProps<MenubarRootProps>();
const emits = defineEmits<{ "update:modelValue": [value: string] }>();
const forwarded = useForwardProps(props);
</script>

<template>
	<MenubarRoot
		v-bind="forwarded"
		data-slot="menubar"
		class="senly-menubar"
		@update:model-value="emits('update:modelValue', String($event))"
	>
		<slot />
	</MenubarRoot>
</template>

<script setup lang="ts">
import type { MenubarContentEmits } from "reka-ui";
import {
	injectMenubarMenuContext,
	injectMenubarRootContext,
	MenubarContent,
	MenubarPortal,
	useEmitAsProps,
} from "reka-ui";
import { computed, shallowRef } from "vue";

import { usePopupState } from "./popup-state";

defineOptions({ inheritAttrs: false });
const emits = defineEmits<MenubarContentEmits>();
const listeners = useEmitAsProps(emits);
const bar = injectMenubarRootContext();
const menu = injectMenubarMenuContext();
const open = computed(() => bar.modelValue.value === menu.value);
const content = shallowRef<{ $el: unknown }>();
const { attrs, forceMount } = usePopupState(open, () => {
	const element = content.value?.$el;
	return element instanceof HTMLElement ? element : null;
});

const anchorVars = {
	"--anchor-width": "var(--reka-menubar-trigger-width)",
	"--available-width": "var(--reka-menubar-content-available-width)",
	"--available-height": "var(--reka-menubar-content-available-height)",
	"--transform-origin": "var(--reka-menubar-content-transform-origin)",
};
</script>

<template>
	<MenubarPortal>
		<MenubarContent
			ref="content"
			class="senly-menu senly-menu__positioner"
			:style="anchorVars"
			side="bottom"
			align="start"
			:side-offset="6"
			:force-mount="forceMount"
			data-slot="menubar-content"
			v-bind="{ ...attrs, ...listeners, ...$attrs }"
		>
			<slot />
		</MenubarContent>
	</MenubarPortal>
</template>

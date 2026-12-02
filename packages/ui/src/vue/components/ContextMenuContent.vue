<script setup lang="ts">
import type { ContextMenuContentEmits } from "reka-ui";
import {
	injectContextMenuRootContext,
	ContextMenuContent,
	ContextMenuPortal,
	useEmitAsProps,
} from "reka-ui";
import { computed, shallowRef } from "vue";

import { usePopupState } from "./popup-state";

defineOptions({ inheritAttrs: false });
const emits = defineEmits<ContextMenuContentEmits>();
const listeners = useEmitAsProps(emits);
const root = injectContextMenuRootContext();
const open = computed(() => root.open.value);
const content = shallowRef<{ $el: unknown }>();
const { attrs, forceMount } = usePopupState(open, () => {
	const element = content.value?.$el;
	return element instanceof HTMLElement ? element : null;
});

const anchorVars = {
	"--anchor-width": "var(--reka-context-menu-trigger-width)",
	"--available-width": "var(--reka-context-menu-content-available-width)",
	"--available-height": "var(--reka-context-menu-content-available-height)",
	"--transform-origin": "var(--reka-context-menu-content-transform-origin)",
};
</script>

<template>
	<ContextMenuPortal>
		<ContextMenuContent
			ref="content"
			class="senly-menu senly-menu__positioner"
			:style="anchorVars"
			:force-mount="forceMount"
			data-slot="context-menu-content"
			v-bind="{ ...attrs, ...listeners, ...$attrs }"
		>
			<slot />
		</ContextMenuContent>
	</ContextMenuPortal>
</template>

<script setup lang="ts">
import { computed } from "vue";

import {
	injectToolbarContext,
	injectToolbarDisabled,
	provideToolbarDisabled,
} from "./toolbar-context";

export interface ToolbarGroupProps {
	disabled?: boolean;
}

const props = withDefaults(defineProps<ToolbarGroupProps>(), {
	disabled: false,
});
const toolbar = injectToolbarContext();
const parent = injectToolbarDisabled();
const disabled = computed(() => parent.disabled() || props.disabled);

provideToolbarDisabled({ disabled: () => disabled.value });
</script>

<template>
	<div
		role="group"
		:data-orientation="toolbar.orientation()"
		:data-disabled="disabled ? '' : undefined"
		data-slot="toolbar-group"
		class="senly-toolbar__group"
	>
		<slot />
	</div>
</template>

<script setup lang="ts">
import type { ToggleEmits, ToggleProps as RekaToggleProps } from "reka-ui";
import { Toggle, useForwardPropsEmits } from "reka-ui";
import { computed } from "vue";

import type { ToggleSize, ToggleVariant } from "./toggle-variants";
import { toggleVariants } from "./toggle-variants";

export interface ToggleProps extends RekaToggleProps {
	variant?: ToggleVariant;
	size?: ToggleSize;
}

const props = withDefaults(defineProps<ToggleProps>(), {
	variant: "default",
	size: "default",
});
const emits = defineEmits<ToggleEmits>();
const forwarded = useForwardPropsEmits(
	computed(() => {
		const { variant: _variant, size: _size, ...rest } = props;
		return rest;
	}),
	emits,
);
</script>

<template>
	<Toggle v-slot="{ pressed }" v-bind="forwarded" as-child>
		<button
			type="button"
			tabindex="0"
			data-slot="toggle"
			:data-pressed="pressed ? '' : undefined"
			:class="toggleVariants({ variant, size })"
		>
			<slot />
		</button>
	</Toggle>
</template>

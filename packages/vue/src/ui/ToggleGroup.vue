<script setup lang="ts" generic="T extends AcceptableValue = string">
import type { AcceptableValue } from "reka-ui";
import { ToggleGroupRoot } from "reka-ui";
import { computed } from "vue";

export interface ToggleGroupProps<T> {
	defaultValue?: T[];
	multiple?: boolean;
	disabled?: boolean;
	loop?: boolean;
	orientation?: "horizontal" | "vertical";
}

const props = withDefaults(defineProps<ToggleGroupProps<T>>(), {
	loop: true,
	orientation: "horizontal",
});

// Base UI's group value is always an array, so single mode is adapted to and from reka-ui's scalar.
const model = defineModel<T[]>();
const value = computed(() => model.value ?? props.defaultValue ?? []);

function onChange(next: AcceptableValue | AcceptableValue[] | undefined) {
	// SAFETY: reka-ui only emits values taken from this group's items, which are typed T.
	model.value = (
		Array.isArray(next) ? next : next === undefined ? [] : [next]
	) as T[];
}
</script>

<template>
	<ToggleGroupRoot
		:type="multiple ? 'multiple' : 'single'"
		:model-value="multiple ? value : value[0]"
		:disabled="disabled"
		:loop="loop"
		:orientation="orientation"
		:data-orientation="orientation"
		data-slot="toggle-group"
		class="senly-toggle-group"
		@update:model-value="onChange"
	>
		<slot />
	</ToggleGroupRoot>
</template>

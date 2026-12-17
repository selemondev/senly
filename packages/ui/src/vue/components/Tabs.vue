<script setup lang="ts">
import type { StringOrNumber } from "reka-ui";
import { TabsRoot } from "reka-ui";
import { computed, shallowReactive, shallowRef, watchEffect } from "vue";

import type { TabEntry } from "./tabs-context";
import { provideTabsRegistry } from "./tabs-context";

export interface TabsProps {
	modelValue?: StringOrNumber;
	defaultValue?: StringOrNumber;
	orientation?: "horizontal" | "vertical";
}

const props = withDefaults(defineProps<TabsProps>(), {
	modelValue: undefined,
	defaultValue: undefined,
	orientation: "horizontal",
});
const emit = defineEmits<{ "update:modelValue": [value: StringOrNumber] }>();

const local = shallowRef(props.defaultValue);
const value = computed(() => props.modelValue ?? local.value);
const entries = shallowReactive(new Set<TabEntry>());
let honorDefault = props.defaultValue !== undefined;

function change(next: StringOrNumber) {
	local.value = next;
	emit("update:modelValue", next);
}

provideTabsRegistry({
	register(entry) {
		entries.add(entry);
		return () => entries.delete(entry);
	},
});

watchEffect(() => {
	if (props.modelValue !== undefined || entries.size === 0) return;
	const tabs = [...entries];
	const current = tabs.find((tab) => tab.value() === local.value);
	if (current && !current.disabled()) {
		honorDefault = false;
		return;
	}
	if (current && honorDefault) return;
	const fallback = tabs.find((tab) => !tab.disabled())?.value();
	if (fallback !== undefined && fallback !== local.value) change(fallback);
});
</script>

<template>
	<TabsRoot
		:model-value="value"
		:orientation="orientation"
		activation-mode="manual"
		data-slot="tabs"
		class="senly-tabs"
		@update:model-value="change"
	>
		<slot />
	</TabsRoot>
</template>

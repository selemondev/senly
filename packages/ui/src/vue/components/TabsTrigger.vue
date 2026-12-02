<script setup lang="ts">
import type { StringOrNumber } from "reka-ui";
import { injectTabsRootContext, TabsTrigger } from "reka-ui";
import type { HTMLAttributes } from "vue";
import { onScopeDispose } from "vue";

import { cn } from "../../lib/utils";
import { injectTabsListContext, injectTabsRegistry } from "./tabs-context";

export interface TabsTriggerProps {
	value: StringOrNumber;
	disabled?: boolean;
	class?: HTMLAttributes["class"];
}

const props = withDefaults(defineProps<TabsTriggerProps>(), {
	disabled: false,
});
const root = injectTabsRootContext();
const list = injectTabsListContext();

onScopeDispose(
	injectTabsRegistry().register({
		value: () => props.value,
		disabled: () => props.disabled,
	}),
);

function activate() {
	if (
		list.activateOnFocus() &&
		!props.disabled &&
		root.modelValue.value !== props.value
	)
		root.changeModelValue(props.value);
}
</script>

<template>
	<TabsTrigger as-child :value="value" :disabled="disabled">
		<button
			type="button"
			:disabled="undefined"
			:tabindex="root.modelValue.value === value ? 0 : -1"
			:aria-disabled="disabled ? 'true' : 'false'"
			data-slot="tabs-trigger"
			:class="cn('senly-tabs__trigger', props.class)"
			@focus="activate"
		>
			<slot />
		</button>
	</TabsTrigger>
</template>

<script setup lang="ts">
import type { UsageTone } from "@senly/billing-core";
import { Toggle } from "@senly/ui/vue/toggle";

defineProps<{
	pressed: boolean;
	tone?: UsageTone;
	reached?: boolean;
	reachedLabel?: string;
}>();

defineEmits<{ toggle: [] }>();
</script>

<template>
	<Toggle
		size="sm"
		:model-value="pressed"
		class="senly-usage-alerts__chip"
		:data-tone="reached ? tone : undefined"
		@update:model-value="$emit('toggle')"
	>
		<svg
			aria-hidden="true"
			viewBox="0 0 16 16"
			class="senly-usage-alerts__check"
		>
			<path
				d="M3.5 8.5 6.5 11.5 12.5 4.5"
				fill="none"
				stroke="currentColor"
				stroke-width="1.75"
				stroke-linecap="round"
				stroke-linejoin="round"
			/>
		</svg>
		<span><slot /></span>
		<template v-if="reached">
			<span aria-hidden="true" class="senly-usage-alerts__dot" />
			<span class="senly-usage-alerts__sr-only">{{ `, ${reachedLabel}` }}</span>
		</template>
	</Toggle>
</template>

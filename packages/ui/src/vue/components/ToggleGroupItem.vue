<script setup lang="ts">
import type { ToggleGroupItemProps } from "reka-ui";
import { ToggleGroupItem } from "reka-ui";

const props = defineProps<ToggleGroupItemProps>();
</script>

<template>
	<ToggleGroupItem
		v-slot="{ pressed, disabled }"
		:value="props.value"
		:disabled="props.disabled"
		as-child
	>
		<button
			type="button"
			data-slot="toggle-group-item"
			:data-pressed="pressed ? '' : undefined"
			:aria-disabled="disabled ? 'true' : 'false'"
			class="senly-toggle-group__item"
		>
			<slot />
		</button>
	</ToggleGroupItem>
</template>

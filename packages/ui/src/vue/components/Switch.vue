<script setup lang="ts">
import type { SwitchRootEmits, SwitchRootProps } from "reka-ui";
import { SwitchRoot, SwitchThumb, useForwardPropsEmits } from "reka-ui";

const props = defineProps<SwitchRootProps>();
const emits = defineEmits<SwitchRootEmits>();
const forwarded = useForwardPropsEmits(props, emits);
</script>

<template>
	<SwitchRoot v-slot="{ checked }" v-bind="forwarded" as-child>
		<button
			type="button"
			data-slot="switch"
			:data-checked="checked ? '' : undefined"
			:data-unchecked="checked ? undefined : ''"
			class="senly-switch"
		>
			<SwitchThumb
				data-slot="switch-thumb"
				:data-checked="checked ? '' : undefined"
				:data-unchecked="checked ? undefined : ''"
				class="senly-switch__thumb"
			/>
		</button>
	</SwitchRoot>
</template>

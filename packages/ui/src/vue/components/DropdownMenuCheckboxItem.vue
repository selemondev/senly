<script setup lang="ts">
import type {
	DropdownMenuCheckboxItemEmits,
	DropdownMenuCheckboxItemProps,
} from "reka-ui";
import {
	DropdownMenuCheckboxItem,
	DropdownMenuItemIndicator,
	useForwardPropsEmits,
} from "reka-ui";

import { CheckIcon } from "./icons";

const props = defineProps<DropdownMenuCheckboxItemProps>();
const emits = defineEmits<DropdownMenuCheckboxItemEmits>();
const forwarded = useForwardPropsEmits(props, emits);
</script>

<template>
	<DropdownMenuCheckboxItem v-slot="{ checked }" v-bind="forwarded" as-child>
		<div
			data-slot="dropdown-menu-checkbox-item"
			:data-checked="checked === true ? '' : undefined"
			:data-unchecked="checked === true ? undefined : ''"
			class="senly-menu__item"
		>
			<DropdownMenuItemIndicator
				force-mount
				class="senly-menu__checkbox"
				aria-hidden="true"
				:data-checked="checked === true ? '' : undefined"
				:data-unchecked="checked === true ? undefined : ''"
			>
				<CheckIcon />
			</DropdownMenuItemIndicator>
			<slot />
		</div>
	</DropdownMenuCheckboxItem>
</template>

<script setup lang="ts">
import type {
	DropdownMenuRadioItemEmits,
	DropdownMenuRadioItemProps,
} from "reka-ui";
import {
	DropdownMenuItemIndicator,
	DropdownMenuRadioItem,
	useForwardPropsEmits,
} from "reka-ui";

import { CheckIcon } from "./icons";

const props = defineProps<DropdownMenuRadioItemProps>();
const emits = defineEmits<DropdownMenuRadioItemEmits>();
const forwarded = useForwardPropsEmits(props, emits);
</script>

<template>
	<DropdownMenuRadioItem v-slot="{ checked }" v-bind="forwarded" as-child>
		<div
			data-slot="dropdown-menu-radio-item"
			:data-checked="checked ? '' : undefined"
			:data-unchecked="checked ? undefined : ''"
			class="senly-menu__item"
		>
			<slot />
			<DropdownMenuItemIndicator
				class="senly-menu__indicator"
				aria-hidden="true"
				:data-checked="checked ? '' : undefined"
			>
				<CheckIcon />
			</DropdownMenuItemIndicator>
		</div>
	</DropdownMenuRadioItem>
</template>

<script setup lang="ts">
import type {
	NavigationMenuContentEmits,
	NavigationMenuContentProps,
} from "reka-ui";
import { NavigationMenuContent, useForwardPropsEmits } from "reka-ui";

const props = defineProps<NavigationMenuContentProps>();
const emits = defineEmits<NavigationMenuContentEmits>();
const forwarded = useForwardPropsEmits(props, emits);
</script>

<template>
	<NavigationMenuContent
		v-bind="forwarded"
		data-slot="navigation-menu-content"
		class="senly-nav-menu__content"
	>
		<slot />
	</NavigationMenuContent>
</template>

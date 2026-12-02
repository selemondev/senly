<script setup lang="ts">
import type { NavigationMenuRootEmits, NavigationMenuRootProps } from "reka-ui";
import { NavigationMenuRoot, useForwardPropsEmits } from "reka-ui";

import NavigationMenuPopup from "./NavigationMenuPopup.vue";

export type NavigationMenuProps = NavigationMenuRootProps;

const props = defineProps<NavigationMenuRootProps>();
const emits = defineEmits<NavigationMenuRootEmits>();
const forwarded = useForwardPropsEmits(props, emits);
</script>

<template>
	<NavigationMenuRoot
		v-bind="forwarded"
		data-slot="navigation-menu"
		class="senly-nav-menu"
	>
		<slot />
		<NavigationMenuPopup />
	</NavigationMenuRoot>
</template>

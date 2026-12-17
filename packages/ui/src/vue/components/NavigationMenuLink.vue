<script setup lang="ts">
import type { NavigationMenuLinkProps, NavigationMenuLinkEmits } from "reka-ui";
import { NavigationMenuLink, useForwardPropsEmits } from "reka-ui";

const props = defineProps<NavigationMenuLinkProps>();
const emits = defineEmits<NavigationMenuLinkEmits>();
const forwarded = useForwardPropsEmits(props, emits);
</script>

<template>
	<NavigationMenuLink
		v-bind="forwarded"
		data-slot="navigation-menu-link"
		class="senly-nav-menu__link"
	>
		<slot />
	</NavigationMenuLink>
</template>

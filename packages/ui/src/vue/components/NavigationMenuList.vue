<script setup lang="ts">
import type { NavigationMenuListProps } from "reka-ui";
import { NavigationMenuList, useForwardProps } from "reka-ui";

const props = defineProps<NavigationMenuListProps>();
const forwarded = useForwardProps(props);
</script>

<template>
	<NavigationMenuList
		v-bind="forwarded"
		data-slot="navigation-menu-list"
		class="senly-nav-menu__list"
	>
		<slot />
	</NavigationMenuList>
</template>

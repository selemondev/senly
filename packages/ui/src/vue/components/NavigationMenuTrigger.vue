<script setup lang="ts">
import type { NavigationMenuTriggerProps } from "reka-ui";
import {
	injectNavigationMenuContext,
	injectNavigationMenuItemContext,
	NavigationMenuTrigger,
	useForwardProps,
} from "reka-ui";
import { computed } from "vue";

const props = defineProps<NavigationMenuTriggerProps>();
const forwarded = useForwardProps(props);
const menu = injectNavigationMenuContext();
const item = injectNavigationMenuItemContext();
const open = computed(() => menu.modelValue.value === item.value);
</script>

<template>
	<NavigationMenuTrigger
		v-bind="forwarded"
		data-slot="navigation-menu-trigger"
		:data-popup-open="open ? '' : undefined"
		class="senly-nav-menu__trigger"
	>
		<slot />
		<svg
			viewBox="0 0 16 16"
			fill="none"
			aria-hidden="true"
			class="senly-nav-menu__icon"
		>
			<path
				d="m4 6 4 4 4-4"
				stroke="currentColor"
				stroke-width="1.5"
				stroke-linecap="round"
				stroke-linejoin="round"
			/>
		</svg>
	</NavigationMenuTrigger>
</template>

<script setup lang="ts">
import { useSidebar } from "./sidebar-context";

export interface SidebarProps {
	side?: "left" | "right";
	collapsible?: "offcanvas" | "icon";
}

withDefaults(defineProps<SidebarProps>(), {
	side: "left",
	collapsible: "offcanvas",
});
const { open } = useSidebar();
</script>

<template>
	<aside
		data-slot="sidebar"
		:data-side="side"
		:data-state="open ? 'expanded' : 'collapsed'"
		:data-collapsible="collapsible"
		class="senly-sidebar"
		:inert="!open && collapsible === 'offcanvas' ? true : undefined"
	>
		<slot />
	</aside>
</template>

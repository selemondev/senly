<script setup lang="ts">
export interface SidebarContentProps {
	density?: "default" | "compact";
}

withDefaults(defineProps<SidebarContentProps>(), { density: "default" });
</script>

<template>
	<div
		data-slot="sidebar-content"
		:data-density="density === 'compact' ? 'compact' : undefined"
		class="senly-sidebar__content"
	>
		<slot />
	</div>
</template>

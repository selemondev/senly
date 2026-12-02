<script setup lang="ts">
export interface SidebarGroupProps {
	pinned?: boolean;
}

withDefaults(defineProps<SidebarGroupProps>(), { pinned: false });
</script>

<template>
	<div
		data-slot="sidebar-group"
		:data-pinned="pinned ? '' : undefined"
		class="senly-sidebar__group"
	>
		<slot />
	</div>
</template>

<script setup lang="ts">
import { useSidebar } from "./sidebar-context";

const { toggle } = useSidebar();
</script>

<template>
	<button
		type="button"
		data-slot="sidebar-trigger"
		class="senly-sidebar__trigger"
		aria-label="Toggle sidebar"
		@click="toggle"
	>
		<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
			<path
				d="M2 4h12M2 8h12M2 12h12"
				stroke="currentColor"
				stroke-width="1.5"
				stroke-linecap="round"
			/>
		</svg>
	</button>
</template>

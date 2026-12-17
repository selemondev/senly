<script setup lang="ts">
export interface PaginationLinkProps {
	isActive?: boolean;
}

defineProps<PaginationLinkProps>();
</script>

<template>
	<a
		:aria-current="isActive ? 'page' : undefined"
		data-slot="pagination-link"
		:data-active="isActive ? 'true' : undefined"
		:class="[
			'senly-pagination__link',
			isActive && 'senly-pagination__link--active',
		]"
	>
		<slot />
	</a>
</template>

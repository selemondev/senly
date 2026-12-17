<script setup lang="ts">
export interface AspectRatioProps {
	ratio?: number;
}

withDefaults(defineProps<AspectRatioProps>(), { ratio: 1 });
</script>

<template>
	<div
		data-slot="aspect-ratio"
		class="senly-aspect-ratio"
		:style="{ aspectRatio: String(ratio) }"
	>
		<slot />
	</div>
</template>

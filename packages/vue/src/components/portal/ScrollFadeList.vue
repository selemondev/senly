<script setup lang="ts">
import { attachScrollFade } from "@senly/billing-core";
import { onBeforeUnmount, onMounted, ref } from "vue";

export type ScrollFadeListProps = {
	maxHeight?: string;
};

defineProps<ScrollFadeListProps>();

const root = ref<HTMLDivElement>();
let detach: (() => void) | undefined;

onMounted(() => {
	if (root.value) detach = attachScrollFade(root.value);
});

onBeforeUnmount(() => detach?.());
</script>

<template>
	<div
		ref="root"
		class="senly-scroll-fade"
		:style="maxHeight ? { maxHeight } : undefined"
	>
		<slot />
	</div>
</template>

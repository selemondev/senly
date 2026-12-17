<script setup lang="ts">
import type { HTMLAttributes } from "vue";

export type SkeletonProps = HTMLAttributes;
</script>

<template>
	<div data-slot="skeleton" class="senly-skeleton"><slot /></div>
</template>

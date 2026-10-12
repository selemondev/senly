<script setup lang="ts">
import type { BadgeVariant } from "./variants";
import { badgeVariants } from "./variants";

export interface BadgeProps {
	variant?: BadgeVariant;
}

withDefaults(defineProps<BadgeProps>(), { variant: "default" });
</script>

<template>
	<span
		data-slot="badge"
		:data-variant="variant"
		:class="badgeVariants({ variant })"
	>
		<slot />
	</span>
</template>

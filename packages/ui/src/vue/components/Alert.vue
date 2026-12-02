<script setup lang="ts">
import type { AlertVariant } from "./alert-variants";
import { alertVariants } from "./alert-variants";

export interface AlertProps {
	variant?: AlertVariant;
}

withDefaults(defineProps<AlertProps>(), { variant: "default" });
</script>

<template>
	<div
		role="alert"
		data-slot="alert"
		:data-variant="variant"
		:class="alertVariants({ variant })"
	>
		<slot />
	</div>
</template>

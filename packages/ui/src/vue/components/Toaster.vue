<script setup lang="ts">
import { ToastPortal, ToastProvider } from "reka-ui";

import { manager } from "./toast-store";
import ToastDeck from "./ToastDeck.vue";

export interface ToasterProps {
	limit?: number;
}

withDefaults(defineProps<ToasterProps>(), { limit: 3 });
</script>

<template>
	<ToastProvider :toast-manager="manager" :limit="limit">
		<ToastPortal>
			<ToastDeck />
		</ToastPortal>
		<slot />
	</ToastProvider>
</template>

<script setup lang="ts">
import {
	Checkout,
	createCheckoutClient,
	type CheckoutClient,
} from "@senly/vue";

import "@senly/vue/styles.css";
import { onMounted, shallowRef, watch } from "vue";

import { useHead, useRoute, useRuntimeConfig } from "#imports";

const route = useRoute();
const { basePath, appName } = useRuntimeConfig().public.senly;
const client = shallowRef<CheckoutClient>();
useHead({
	title: "Checkout",
	meta: [{ name: "referrer", content: "no-referrer" }],
});

onMounted(() => {
	watch(
		() => route.params.token,
		(token, _, onCleanup) => {
			if (!token || Array.isArray(token)) return;
			const checkout = createCheckoutClient({ apiURL: basePath, token });
			client.value = checkout;
			onCleanup(() => checkout.destroy());
		},
		{ immediate: true },
	);
});
</script>

<template>
	<main
		id="main"
		style="display: grid; justify-items: center; padding: 2rem 1rem"
	>
		<Checkout
			v-if="client"
			:key="String(route.params.token)"
			:client="client"
			:merchant="appName ? { name: appName } : undefined"
		/>
	</main>
</template>

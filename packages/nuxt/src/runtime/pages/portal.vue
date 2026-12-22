<script setup lang="ts">
import {
	CustomerPortal,
	createCustomerPortalClient,
	type CustomerPortalClient,
} from "@senly/vue";

import "@senly/vue/styles.css";
import { onMounted, shallowRef, watch } from "vue";

import { useHead, useRoute, useRuntimeConfig } from "#imports";

const route = useRoute();
const { basePath } = useRuntimeConfig().public.senly;
const client = shallowRef<CustomerPortalClient>();
useHead({
	title: "Billing",
	meta: [{ name: "referrer", content: "no-referrer" }],
});

onMounted(() => {
	watch(
		() => route.params.token,
		(token, _, onCleanup) => {
			if (!token || Array.isArray(token)) return;
			const portal = createCustomerPortalClient({ apiURL: basePath, token });
			client.value = portal;
			onCleanup(() => portal.destroy());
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
		<CustomerPortal
			v-if="client"
			:key="String(route.params.token)"
			:client="client"
		/>
	</main>
</template>

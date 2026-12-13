<script setup lang="ts">
import { Checkout, createCheckoutClient } from "@senlys/vue";
import { onBeforeUnmount, shallowRef, watch } from "vue";

const props = defineProps<{ token: string }>();
const client = shallowRef(
	createCheckoutClient({ apiURL: "/api/billing", token: props.token }),
);

watch(
	() => props.token,
	(token) => {
		client.value.destroy();
		client.value = createCheckoutClient({ apiURL: "/api/billing", token });
	},
);

onBeforeUnmount(() => client.value.destroy());

function openDashboard() {
	window.location.assign("/dashboard");
}
</script>

<template>
	<Checkout
		:client="client"
		:merchant="{ name: 'Acme' }"
		@continue="openDashboard"
	/>
</template>

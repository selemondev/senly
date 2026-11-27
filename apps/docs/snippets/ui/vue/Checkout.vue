<script setup lang="ts">
import { Checkout, createCheckoutClient } from "@senly/vue";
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
		:product="{ name: 'Acme Pro' }"
		mode="subscription"
		:price="2500"
		price-note="per month"
		:total="2500"
		:format="{ style: 'currency', currency: 'KES', maximumFractionDigits: 0 }"
		locales="en-KE"
		@continue="openDashboard"
	/>
</template>

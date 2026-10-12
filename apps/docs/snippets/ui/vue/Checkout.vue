<script setup lang="ts">
import {
	Checkout,
	type CheckoutPayment,
	type CheckoutStatus,
} from "@senly/vue";
import { ref } from "vue";

const status = ref<CheckoutStatus>("idle");

async function pay(payment: CheckoutPayment) {
	status.value = "processing";
	const res = await fetch("/api/checkout/pay", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(payment),
	});
	status.value = res.ok ? "succeeded" : "failed";
}

function openDashboard() {
	window.location.assign("/dashboard");
}
</script>

<template>
	<Checkout
		:merchant="{ name: 'Acme' }"
		:product="{ name: 'Acme Pro' }"
		mode="subscription"
		:price="2500"
		price-note="per month"
		:total="2500"
		:format="{ style: 'currency', currency: 'KES', maximumFractionDigits: 0 }"
		locales="en-KE"
		:status="status"
		@pay="pay"
		@retry="status = 'idle'"
		@continue="openDashboard"
	/>
</template>

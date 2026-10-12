<script setup lang="ts">
import {
	PricingTable,
	type PricingInterval,
	type PricingPlan,
} from "@senly/vue";

const plans: PricingPlan[] = [
	{
		id: "starter",
		name: "Starter",
		price: { monthly: 1000, yearly: 10000 },
		features: ["Hosted checkout", "M-PESA and Airtel Money", "Email support"],
	},
	{
		id: "pro",
		name: "Pro",
		price: { monthly: 2500, yearly: 25000 },
		features: ["Everything in Starter", "Usage billing", "Customer portal"],
		badge: "Most popular",
		highlighted: true,
	},
];

async function choosePlan(planId: string, interval: PricingInterval) {
	const res = await fetch("/api/checkout", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ planId, interval }),
	});
	window.location.assign((await res.json()).url);
}
</script>

<template>
	<PricingTable
		:plans="plans"
		default-interval="yearly"
		yearly-badge="2 months free"
		:format="{ style: 'currency', currency: 'KES', maximumFractionDigits: 0 }"
		locales="en-KE"
		@select="choosePlan"
	/>
</template>

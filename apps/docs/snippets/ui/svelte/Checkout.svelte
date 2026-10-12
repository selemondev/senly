<script lang="ts">
	import {
		Checkout,
		type CheckoutPayment,
		type CheckoutStatus,
	} from "@senly/svelte";

	let status = $state<CheckoutStatus>("idle");

	async function pay(payment: CheckoutPayment) {
		status = "processing";
		const res = await fetch("/api/checkout/pay", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(payment),
		});
		status = res.ok ? "succeeded" : "failed";
	}
</script>

<Checkout
	merchant={{ name: "Acme" }}
	product={{ name: "Acme Pro" }}
	mode="subscription"
	price={2500}
	priceNote="per month"
	total={2500}
	format={{ style: "currency", currency: "KES", maximumFractionDigits: 0 }}
	locales="en-KE"
	{status}
	onPay={pay}
	onRetry={() => (status = "idle")}
	onContinue={() => window.location.assign("/dashboard")}
/>

<script lang="ts">
	import { Checkout, createCheckoutClient } from "@senly/svelte";

	let { token }: { token: string } = $props();
	const client = $derived(
		createCheckoutClient({ apiURL: "/api/billing", token }),
	);
	$effect(() => {
		const active = client;
		return () => active.destroy();
	});
</script>

<Checkout
	{client}
	merchant={{ name: "Acme" }}
	product={{ name: "Acme Pro" }}
	mode="subscription"
	price={2500}
	priceNote="per month"
	total={2500}
	format={{ style: "currency", currency: "KES", maximumFractionDigits: 0 }}
	locales="en-KE"
	onContinue={() => window.location.assign("/dashboard")}
/>

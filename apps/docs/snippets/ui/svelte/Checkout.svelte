<script lang="ts">
	import { Checkout, createCheckoutClient } from "@senlys/svelte";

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
	onContinue={() => window.location.assign("/dashboard")}
/>

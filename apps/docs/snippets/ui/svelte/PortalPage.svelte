<script lang="ts">
	import { CustomerPortal, createCustomerPortalClient } from "@senlys/svelte";

	let { token }: { token: string } = $props();
	const client = $derived(
		createCustomerPortalClient({ apiURL: "/api/billing", token }),
	);
	$effect(() => {
		const active = client;
		return () => active.destroy();
	});
</script>

<CustomerPortal {client} />

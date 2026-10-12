<script lang="ts" module>
	import { DEFAULT_NETWORKS as NETWORK_OPTIONS } from "@senly/billing-core";

	import AirtelMoneyLogo from "./AirtelMoneyLogo.svelte";
	import MpesaLogo from "./MpesaLogo.svelte";
	import type { CheckoutNetwork } from "./types.js";

	const LOGOS = {
		"airtel-money": airtelMoneyLogo,
		mpesa: mpesaLogo,
	};

	export const DEFAULT_NETWORKS: CheckoutNetwork[] = NETWORK_OPTIONS.map(
		(network) => ({ ...network, logo: LOGOS[network.id] }),
	);
</script>

{#snippet airtelMoneyLogo()}<AirtelMoneyLogo />{/snippet}
{#snippet mpesaLogo()}<MpesaLogo />{/snippet}

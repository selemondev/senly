<script lang="ts">
	import type { NetworkLogo } from "@senly/billing-core";

	import LogoMark from "./LogoMark.svelte";

	type Props = {
		amount: string;
		asset: string;
		assetLogo?: NetworkLogo | null;
		fiat: string;
		countdown: string | null;
		countdownLabel: string;
		paused: boolean;
	};

	let { amount, asset, assetLogo, fiat, countdown, countdownLabel, paused }: Props = $props();
</script>

<div class="senly-checkout__amount-card"
	><p class="senly-checkout__amount-card-token" translate="no"
		>{#if assetLogo}<LogoMark
				class="senly-checkout__amount-card-logo"
				logo={assetLogo}
			/>{/if}<span class="senly-checkout__amount-card-value">{amount} {asset}</span></p
	><p class="senly-checkout__amount-card-fiat">{fiat}</p
	>{#if countdown !== null}<p
			class="senly-checkout__pill senly-checkout__amount-card-countdown"
			data-paused={paused ? "" : undefined}
		>{countdownLabel}</p>{/if}</div
>

<script lang="ts">
	import { type NetworkLogo, walletIcon } from "@senly/billing-core";

	import LogoMark from "./LogoMark.svelte";

	type Props = { icon: string | null; name: string; logo?: NetworkLogo | null };

	let { icon, name, logo }: Props = $props();
	const source = $derived(walletIcon(icon));
</script>

{#if source}<img
		class="senly-checkout__wallet-icon"
		src={source}
		alt=""
		width={32}
		height={32}
		draggable={false}
	/>{:else if logo}<span class="senly-checkout__wallet-icon" aria-hidden="true"
		><LogoMark {logo} /></span
	>{:else}<span
		class="senly-checkout__wallet-icon senly-checkout__wallet-initial"
		aria-hidden="true">{name.trim().charAt(0).toUpperCase()}</span
	>{/if}

<script lang="ts">
	import { carryIcon, type IconRect, type NetworkLogo } from "@senly/billing-core";
	import { onMount, untrack } from "svelte";

	import { walletAccentStyle } from "./wallet-accent.svelte";
	import WalletIcon from "./WalletIcon.svelte";

	type Props = {
		icon: string | null;
		name: string;
		logo?: NetworkLogo | null;
		from?: IconRect | null;
	};

	let { icon, name, logo, from = null }: Props = $props();
	const style = walletAccentStyle(() => ({ name, icon, logo }));
	let iconElement = $state<HTMLSpanElement>();
	const carried = untrack(() => from);

	onMount(() => {
		if (!iconElement) return;
		const animation = carryIcon(iconElement, carried);
		return () => animation?.cancel();
	});
</script>

<div class="senly-checkout__connecting" style={style()} aria-hidden="true"
	><svg class="senly-checkout__connecting-ring" viewBox="0 0 88 88" fill="none" focusable="false"
		><circle
			class="senly-checkout__connecting-track"
			cx="44"
			cy="44"
			r="42"
			stroke-width="2.5"
		/><circle
			class="senly-checkout__connecting-arc"
			cx="44"
			cy="44"
			r="42"
			stroke-width="2.5"
			stroke-linecap="round"
			pathLength="100"
			stroke-dasharray="22 78"
		/></svg
	><span
		bind:this={iconElement}
		class="senly-checkout__connecting-icon"
		data-carried={from ? "" : undefined}><WalletIcon {icon} {name} {logo} /></span
	></div
>

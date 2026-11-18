<script lang="ts">
	import type { IconRect, NetworkLogo } from "@senly/billing-core";

	import WalletIcon from "./WalletIcon.svelte";

	type Props = {
		name: string;
		icon: string | null;
		logo?: NetworkLogo | null;
		detail?: string;
		accessibleName: string;
		href?: string;
		onSelect?: (iconRect: IconRect | null) => void;
		disabled?: boolean;
	};

	let {
		name,
		icon,
		logo,
		detail,
		accessibleName,
		href,
		onSelect,
		disabled = false,
	}: Props = $props();

	function select(event: MouseEvent & { currentTarget: HTMLElement }) {
		onSelect?.(
			event.currentTarget
				.querySelector(".senly-checkout__wallet-icon")
				?.getBoundingClientRect() ?? null,
		);
	}
</script>

{#snippet content()}<span class="senly-checkout__wallet-row-text"
		><span class="senly-checkout__wallet-row-name">{name}</span
		>{#if detail}<span class="senly-checkout__wallet-row-detail">{detail}</span>{/if}</span
	><WalletIcon {icon} {name} {logo} />{/snippet}

{#if href !== undefined && !disabled}<a
		class="senly-checkout__wallet-row"
		{href}
		aria-label={accessibleName}
		onclick={onSelect ? select : undefined}>{@render content()}</a
	>{:else}<button
		type="button"
		class="senly-checkout__wallet-row"
		aria-label={accessibleName}
		{disabled}
		onclick={onSelect ? select : undefined}>{@render content()}</button
	>{/if}

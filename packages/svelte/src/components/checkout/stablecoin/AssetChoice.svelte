<script lang="ts">
	import {
		stablecoinFeeNote,
		STABLECOIN_CHECKOUT_DEFAULTS as C,
		type StablecoinNetworkOption,
		type ReservationPhase,
		stablecoinAssetColor,
		stablecoinAssetLogo,
		stablecoinNetworkColor,
		stablecoinNetworkLogo,
	} from "@senly/billing-core";
	import { Button } from "@senly/ui/svelte/button";
	import { untrack } from "svelte";

	import LogoMark from "./LogoMark.svelte";
	import Note from "./Note.svelte";

	type Props = {
		reservation: ReservationPhase;
		id: string;
		networks: readonly StablecoinNetworkOption[];
		note: string | null;
		onContinue: (choice: { network: string; asset: string }) => void;
	};

	let { id, networks, note, onContinue, reservation }: Props = $props();
	const tokens = $derived([
		...new Set(networks.flatMap((entry) => entry.assets.map((item) => item.symbol))),
	]);
	let token = $state(untrack(() => tokens[0] ?? ""));
	const offered = $derived(
		networks.filter((entry) => entry.assets.some((item) => item.symbol === token)),
	);
	let networkId = $state(untrack(() => offered[0]?.id ?? ""));
	const chosen = $derived(offered.find((entry) => entry.id === networkId) ?? offered[0]);
</script>

<fieldset disabled={reservation !== null} class="senly-checkout__stablecoin-fieldset"
	><legend class="senly-checkout__label">{C.tokenLabel}</legend><div
		class="senly-checkout__stablecoin-choices"
		>{#each tokens as symbol (symbol)}{const logo = $derived(stablecoinAssetLogo(symbol))}<label
				class="senly-checkout__stablecoin-choice"
				data-selected={symbol === token ? "" : undefined}
				style:--senly-stablecoin-tint={stablecoinAssetColor(symbol)}
				><input
					type="radio"
					class="senly-checkout__stablecoin-choice-radio"
					name={`${id}-token`}
					value={symbol}
					checked={symbol === token}
					onchange={() => (token = symbol)}
				/>{#if logo}<span class="senly-checkout__stablecoin-choice-logo"
						><LogoMark {logo} size={20} /></span
					>{/if}<span class="senly-checkout__stablecoin-choice-label" title={symbol}
					>{symbol}</span
				></label
			>{/each}</div
	></fieldset
><fieldset disabled={reservation !== null} class="senly-checkout__stablecoin-fieldset"
	><legend class="senly-checkout__label">{C.networkLabel}</legend><div
		class="senly-checkout__stablecoin-choices"
		>{#each offered as entry (entry.id)}{const logo = $derived(stablecoinNetworkLogo(entry.id))}<label
				class="senly-checkout__stablecoin-choice"
				data-selected={entry.id === chosen?.id ? "" : undefined}
				style:--senly-stablecoin-tint={stablecoinNetworkColor(entry.id)}
				><input
					type="radio"
					class="senly-checkout__stablecoin-choice-radio"
					name={`${id}-network`}
					value={entry.id}
					checked={entry.id === chosen?.id}
					onchange={() => (networkId = entry.id)}
				/>{#if logo}<span class="senly-checkout__stablecoin-choice-logo"
						><LogoMark {logo} size={20} /></span
					>{/if}<span class="senly-checkout__stablecoin-choice-label" title={entry.name}
					>{entry.name}</span
				></label
			>{/each}</div
	></fieldset
>{#if chosen}<p class="senly-checkout__stablecoin-fee"
		>{stablecoinFeeNote(chosen, token)}</p
	>{/if}{#if note}<Note tone="error" text={note} />{/if}<div
	class="senly-checkout__stablecoin-actions"
	><Button
		class="senly-checkout__stablecoin-primary senly-checkout__reserve"
		disabled={!chosen || reservation !== null}
		focusableWhenDisabled={reservation !== null}
		pending={reservation === "pending"}
		onclick={() => {
			if (chosen) onContinue({ network: chosen.id, asset: token });
		}}>{reservation === "pending" ? C.reservingLabel : C.continueLabel}</Button
	></div
>

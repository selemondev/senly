<script lang="ts">
	import {
		fill,
		type NetworkLogo,
		STABLECOIN_CHECKOUT_DEFAULTS as C,
		type StablecoinAttemptView,
	} from "@senly/billing-core";
	import type { Snippet } from "svelte";

	import AddressText from "./AddressText.svelte";
	import CopyButton from "./CopyButton.svelte";
	import LogoMark from "./LogoMark.svelte";
	import Note from "./Note.svelte";
	import QrCode from "./QrCode.svelte";

	type Props = {
		id: string;
		attempt: StablecoinAttemptView;
		amount: string;
		asset: string;
		networkName: string;
		networkLogo: NetworkLogo | null;
		paymentUriVerified: boolean;
		feeNote: string | null;
		qrShown: boolean;
		amountCard: Snippet;
		notes: Snippet;
		onShowQr: () => void;
		onReport: (txId: string) => void;
	};

	let {
		id,
		attempt,
		amount,
		asset,
		networkName,
		networkLogo,
		paymentUriVerified,
		feeNote,
		qrShown,
		amountCard,
		notes,
		onShowQr,
		onReport,
	}: Props = $props();

	let reporting = $state(false);
	let txId = $state("");
	let input = $state<HTMLInputElement>();
	let toggle = $state<HTMLButtonElement>();
	let returnFocus = false;

	$effect(() => {
		if (reporting) input?.focus();
		else if (returnFocus) {
			returnFocus = false;
			toggle?.focus();
		}
	});

	const inputId = $derived(`${id}-txid`);
	const qrValue = $derived(
		paymentUriVerified && attempt.paymentUri ? attempt.paymentUri : attempt.address,
	);

	function submit() {
		if (!txId.trim()) return;
		onReport(txId);
		txId = "";
		returnFocus = true;
		reporting = false;
	}
</script>

{@render amountCard()}{#if qrShown}<QrCode
		value={qrValue}
		mark={networkLogo}
		label={fill(C.sendQrName, { network: networkName })}
	/><p class="senly-checkout__stablecoin-divider"><span>{C.orLabel}</span></p>{:else}<div
		class="senly-checkout__stablecoin-actions"
		><button type="button" class="senly-checkout__stablecoin-secondary" onclick={onShowQr}
			>{C.payFromAnotherDeviceLabel}</button
		></div
	>{/if}<dl class="senly-checkout__stablecoin-rows"
	><div class="senly-checkout__stablecoin-row"
		><dt>{C.amountLabel}</dt><dd
			><span class="senly-checkout__stablecoin-value" translate="no">{amount}</span><CopyButton
				value={amount}
				label={C.copyLabel}
				copiedLabel={C.amountCopiedMessage}
				accessibleName={C.copyAmountName}
				variant="icon"
			/></dd
		></div
	><div class="senly-checkout__stablecoin-row"
		><dt>{C.addressLabel}</dt><dd
			><AddressText address={attempt.address} short /><CopyButton
				value={attempt.address}
				label={C.copyLabel}
				copiedLabel={C.addressCopiedMessage}
				accessibleName={C.copyAddressName}
				variant="icon"
			/></dd
		></div
	><div class="senly-checkout__stablecoin-row"
		><dt>{C.networkLabel}</dt><dd
			>{#if networkLogo}<LogoMark logo={networkLogo} size={16} />{/if}<span
				class="senly-checkout__stablecoin-value">{networkName}</span
			><CopyButton
				value={networkName}
				label={C.copyLabel}
				copiedLabel={C.copiedLabel}
				accessibleName={`${C.copyLabel} ${C.networkLabel.toLowerCase()}`}
				variant="icon"
			/></dd
		></div
	></dl
>{#if feeNote}<p class="senly-checkout__stablecoin-fee">{feeNote}</p>{/if}<p
	class="senly-checkout__stablecoin-address-block"><AddressText address={attempt.address} /></p
><Note tone="warning" text={C.lookAlikeWarning} />{#if attempt.stage === "partially_paid"}<Note
		tone="info"
		text={fill(C.remainingNote, { amount, asset })}
	/>{/if}{@render notes()}{#if reporting}<div class="senly-checkout__stablecoin-txid"
		><label for={inputId} class="senly-checkout__label">{C.transactionIdLabel}</label><div
			class="senly-checkout__stablecoin-txid-field"
			><input
				bind:this={input}
				id={inputId}
				class="senly-checkout__input"
				value={txId}
				autocomplete="off"
				spellcheck={false}
				translate="no"
				oninput={(event) => (txId = event.currentTarget.value)}
				onkeydown={(event) => {
					if (event.key !== "Enter") return;
					event.preventDefault();
					submit();
				}}
			/><button type="button" class="senly-checkout__stablecoin-secondary" onclick={submit}
				>{C.transactionIdSubmitLabel}</button
			></div
		></div
	>{:else}<button
		bind:this={toggle}
		type="button"
		class="senly-checkout__stablecoin-link"
		aria-expanded={false}
		onclick={() => (reporting = true)}>{C.transactionIdLabel}</button
	>{/if}

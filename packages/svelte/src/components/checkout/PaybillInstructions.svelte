<script lang="ts">
	import {
		CHECKOUT_DEFAULTS as C,
		checkoutPaybillAmount,
		fill,
		formatCheckoutAmount,
		formatCountdown,
		type PayWithReferenceView,
	} from "@senly/billing-core";

	import CopyButton from "./stablecoin/CopyButton.svelte";

	let {
		view,
		onSwitchToPrompt,
	}: { view: PayWithReferenceView; onSwitchToPrompt: () => void } = $props();

	let now = $state(Date.now());
	const skew = $derived(Date.parse(view.serverTime) - Date.now());

	$effect(() => {
		void view;
		now = Date.now();
		const timer = window.setInterval(() => (now = Date.now()), 1000);
		return () => window.clearInterval(timer);
	});

	const countdown = $derived(formatCountdown(Date.parse(view.expiresAt) - (now + skew)));
	const amount = $derived(formatCheckoutAmount(view.amount, view.currency));
	const rows = $derived([
		{
			label: C.paybillNumberLabel,
			value: view.account,
			copy: view.account,
			name: C.copyPaybillNumberName,
			copied: C.paybillNumberCopiedMessage,
		},
		{
			label: C.accountNumberLabel,
			value: view.reference,
			copy: view.reference,
			name: C.copyAccountNumberName,
			copied: C.accountNumberCopiedMessage,
		},
		{
			label: C.amountLabel,
			value: amount,
			copy: checkoutPaybillAmount(view.amount, view.currency),
			name: C.copyAmountName,
			copied: C.amountCopiedMessage,
		},
	]);
</script>

<div class="senly-checkout__paybill"
	><div class="senly-checkout__paybill-head"
		><p class="senly-checkout__paybill-title">{fill(C.paybillTitle, { amount })}</p
		><p class="senly-checkout__pill senly-checkout__paybill-countdown"
			>{fill(C.paybillValidFor, { time: countdown })}</p
		></div
	><dl class="senly-checkout__stablecoin-rows"
		>{#each rows as row (row.label)}<div class="senly-checkout__stablecoin-row"
				><dt>{row.label}</dt
				><dd
					><span class="senly-checkout__stablecoin-value" translate="no">{row.value}</span
					><CopyButton
						value={row.copy}
						label={C.copyLabel}
						copiedLabel={row.copied}
						accessibleName={row.name}
						variant="icon"
					/></dd
				></div
			>{/each}</dl
	><p class="senly-checkout__stablecoin-note">{C.paybillExactAmountNote}</p
	><button type="button" class="senly-checkout__stablecoin-secondary" onclick={onSwitchToPrompt}
		>{C.usePhonePromptLabel}</button
	></div
>

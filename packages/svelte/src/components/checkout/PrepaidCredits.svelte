<script lang="ts" module>
	import type { PrepaidCreditsProps } from "./types.js";

	export type { PrepaidCreditsProps };
</script>

<script lang="ts">
	import {
		createPrepaidMoneyFormat,
		DEFAULT_PREPAID_CREDITS_PRESETS,
		defaultPrepaidCreditsLabels,
		fill,
		initialPrepaidAmountChoice,
		initialPrepaidCustomAmount,
		parsePrepaidAmount,
		PREPAID_CUSTOM_AMOUNT,
		PREPAID_RECEIPT_DELAY_MS,
		prepaidApproveText,
		prepaidBalanceTone,
		prepaidDaysLeft,
		prepaidDaysLeftText,
		prepaidLowBalanceThreshold,
		prepaidSelectedAmount,
		mobileMoneyPhoneNumber,
		validateMobileMoneyPhone,
		validatePrepaidAmount,
	} from "@senly/billing-core";
	import { tick, untrack } from "svelte";

	import RenderNode from "../../internal/RenderNode.svelte";
	import { cn } from "../../ui/cn.js";
	import Select from "../../ui/select.svelte";
	import SelectContent from "../../ui/select-content.svelte";
	import SelectItem from "../../ui/select-item.svelte";
	import SelectTrigger from "../../ui/select-trigger.svelte";
	import SelectValue from "../../ui/select-value.svelte";
	import AnimatedNumber from "../portal/AnimatedNumber.svelte";
	import { DEFAULT_NETWORKS } from "./DefaultNetworks.svelte";
	import type { CheckoutNetwork, PrepaidCreditsTopUpRequest } from "./types.js";

	let {
		balance,
		baseline,
		dailyUsage,
		lowBalanceThreshold,
		presets = DEFAULT_PREPAID_CREDITS_PRESETS,
		defaultAmount,
		onAmountChange,
		minAmount,
		maxAmount,
		networks: networksProp,
		defaultNetwork = "",
		network: networkProp = $bindable(),
		onNetworkChange,
		defaultPhoneNumber = "",
		phoneNumber: phoneNumberProp = $bindable(),
		onPhoneNumberChange,
		status = "idle",
		onTopUp,
		onRetry,
		onDone,
		error,
		reference,
		history,
		format,
		locales,
		labels: labelsProp,
		class: className,
	}: PrepaidCreditsProps = $props();

	const labels = $derived({ ...defaultPrepaidCreditsLabels, ...labelsProp });
	const id = $props.id();
	const titleId = `${id}-title`;
	const formTitleId = `${id}-form-title`;
	const historyTitleId = `${id}-history-title`;
	const balanceLabelId = `${id}-balance-label`;
	const statusId = `${id}-status`;
	const customId = `${id}-custom`;
	const customErrorId = `${id}-custom-error`;
	const phoneId = `${id}-phone`;
	const phoneErrorId = `${id}-phone-error`;
	const networkLabelId = `${id}-network-label`;
	const networkTriggerId = `${id}-network`;

	const moneyFormat = $derived(createPrepaidMoneyFormat(locales, format));
	const formatMoney = (value: number) => moneyFormat.formatMoney(value);

	let choice = $state(untrack(() => initialPrepaidAmountChoice(presets, defaultAmount)));
	let customValue = $state(untrack(() => initialPrepaidCustomAmount(presets, defaultAmount)));
	const amount = $derived(prepaidSelectedAmount(choice, customValue));

	// Uncontrolled fields start from their default* prop; every change is written to the bindable so `bind:` works.
	const initial = untrack(() => ({ network: defaultNetwork, phoneNumber: defaultPhoneNumber }));
	const network = $derived(networkProp ?? initial.network);
	const phoneNumber = $derived(phoneNumberProp ?? initial.phoneNumber);

	const networks = $derived(networksProp?.length ? networksProp : DEFAULT_NETWORKS);
	const selectedNetwork = $derived(
		networks.find((option) => option.id === network) ?? networks[0]!,
	);
	const networkItems = $derived(
		networks.map((option) => ({ value: option.id, label: option.label })),
	);

	function setNetworkId(next: string) {
		if (next === network) return;
		networkProp = next;
		onNetworkChange?.(next);
	}
	function setPhone(next: string) {
		if (next === phoneNumber) return;
		phoneNumberProp = next;
		onPhoneNumberChange?.(next);
	}

	let amountError = $state<string | null>(null);
	let phoneError = $state<string | null>(null);
	// What the receipt reports, taken at submit so later edits can't change it.
	let submitted = $state<{
		request: PrepaidCreditsTopUpRequest;
		networkLabel: string;
	} | null>(null);

	const processing = $derived(status === "processing");
	const succeeded = $derived(status === "succeeded");
	const failed = $derived(status === "failed");
	const locked = $derived(processing || succeeded);
	const phase = $derived(succeeded ? "paid" : processing ? "pending" : "idle");

	let receipt = $state(untrack(() => status === "succeeded"));
	$effect(() => {
		if (!succeeded) {
			receipt = false;
			return;
		}
		const timer = window.setTimeout(() => (receipt = true), PREPAID_RECEIPT_DELAY_MS);
		return () => clearTimeout(timer);
	});

	let submitButton = $state<HTMLButtonElement>();
	let successElement = $state<HTMLDivElement>();
	let successTitleElement = $state<HTMLHeadingElement>();
	let submitFocused = false;
	let focusInReceipt = false;
	// The form goes inert as the receipt shows, and back again on Done; keyboard focus follows the visible view.
	$effect(() => {
		const shown = receipt;
		untrack(() => {
			if (shown && submitFocused) {
				submitFocused = false;
				successTitleElement?.focus();
			}
			if (!shown && focusInReceipt) {
				focusInReceipt = false;
				// The form is still inert when this runs; its attribute clears in the same flush, after effects.
				void tick().then(() => submitButton?.focus());
			}
		});
	});

	const threshold = $derived(prepaidLowBalanceThreshold(lowBalanceThreshold, baseline));
	const tone = $derived(prepaidBalanceTone(balance, threshold));
	const showMeter = $derived(baseline !== undefined && baseline > 0);
	const ratio = $derived(
		baseline !== undefined && baseline > 0 ? Math.min(Math.max(balance / baseline, 0), 1) : 0,
	);
	const baselineText = $derived(
		baseline !== undefined && baseline > 0
			? fill(labels.baseline, { baseline: formatMoney(baseline) })
			: null,
	);
	const daysText = $derived(
		prepaidDaysLeftText(prepaidDaysLeft(balance, dailyUsage), labels, locales),
	);

	const approveText = $derived(
		prepaidApproveText(labels, formatMoney(submitted?.request.amount ?? amount ?? 0), phoneNumber),
	);
	const failureText = $derived(error ?? labels.failed);

	function submit(request: PrepaidCreditsTopUpRequest, networkLabel: string) {
		submitted = { request, networkLabel };
		onTopUp?.(request);
	}

	function handleSubmit(event: SubmitEvent) {
		event.preventDefault();
		if (locked) return;
		const nextAmountError = validatePrepaidAmount(
			amount,
			{ choice, customValue, minAmount, maxAmount },
			labels,
			formatMoney,
		);
		const nextPhoneError = validateMobileMoneyPhone(
			phoneNumber,
			selectedNetwork.id,
			labels.phoneRequired,
			labels.phoneInvalid,
			labels.phoneKenyan,
		);
		amountError = nextAmountError;
		phoneError = nextPhoneError;
		if (nextAmountError || nextPhoneError || amount === null) {
			if (nextAmountError && choice === PREPAID_CUSTOM_AMOUNT)
				document.getElementById(customId)?.focus();
			else if (nextPhoneError) document.getElementById(phoneId)?.focus();
			return;
		}
		submit(
			{
				amount,
				network: selectedNetwork.id,
				phoneNumber: mobileMoneyPhoneNumber(phoneNumber, selectedNetwork.id),
			},
			selectedNetwork.label,
		);
	}

	function retry() {
		if (onRetry) {
			onRetry();
			return;
		}
		if (submitted) submit(submitted.request, submitted.networkLabel);
	}

	function choosePreset(value: number) {
		choice = String(value);
		customValue = "";
		amountError = null;
		onAmountChange?.(value);
	}

	function changeCustom(value: string) {
		choice = PREPAID_CUSTOM_AMOUNT;
		customValue = value;
		amountError = null;
		onAmountChange?.(parsePrepaidAmount(value));
	}
</script>

{#snippet checkIcon()}<svg
		viewBox="0 0 16 16"
		fill="none"
		stroke="currentColor"
		stroke-width="1.5"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
		focusable="false"><path d="M3.75 8.25l2.75 2.75 5.75-6" /></svg
	>{/snippet}

{#snippet alertIcon()}<svg
		viewBox="0 0 16 16"
		width="16"
		height="16"
		fill="none"
		stroke="currentColor"
		stroke-width="1.5"
		stroke-linecap="round"
		aria-hidden="true"
		focusable="false"><circle cx="8" cy="8" r="6.25" /><path d="M8 4.75v4M8 10.9v.15" /></svg
	>{/snippet}

{#snippet submitIcon()}<svg
		class="senly-prepaid-credits__submit-ring"
		viewBox="0 0 16 16"
		fill="none"
		stroke="currentColor"
		stroke-width="1"
		stroke-linecap="round"
		aria-hidden="true"
		focusable="false"
		><circle class="senly-prepaid-credits__submit-arc" cx="8" cy="8" r="7" /></svg
	><svg
		class="senly-prepaid-credits__submit-tick"
		viewBox="0 0 16 16"
		fill="none"
		stroke="currentColor"
		stroke-width="1"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
		focusable="false"
		><path class="senly-prepaid-credits__submit-check" d="M5.25 8.25l1.9 1.9 3.6-3.9" /></svg
	>{/snippet}

{#snippet networkOption(option: CheckoutNetwork)}<span class="senly-prepaid-credits__network"
		>{#if option.logo}<span class="senly-prepaid-credits__network-logo" aria-hidden="true"
				><RenderNode node={option.logo} /></span
			>{/if}<span class="senly-prepaid-credits__network-label">{option.label}</span></span
	>{/snippet}

<section
	class={cn("senly-prepaid-credits", className)}
	data-tone={tone}
	data-status={status}
	aria-labelledby={titleId}
>
	<div class="senly-prepaid-credits__layout"
		><div class="senly-prepaid-credits__balance"
			><h2 id={titleId} class="senly-prepaid-credits__title"><RenderNode node={labels.title} /></h2
			><div class="senly-prepaid-credits__figure"
				><p id={balanceLabelId} class="senly-prepaid-credits__balance-label"
					><RenderNode node={labels.balance} /></p
				><p class="senly-prepaid-credits__amount"
					><AnimatedNumber value={balance} {format} {locales} /></p
				></div
			>{#if showMeter && baseline !== undefined}<div class="senly-prepaid-credits__gauge"
					><div
						role="meter"
						aria-labelledby={balanceLabelId}
						aria-valuemin={0}
						aria-valuemax={baseline}
						aria-valuenow={Math.min(Math.max(balance, 0), baseline)}
						aria-valuetext={`${formatMoney(balance)} ${baselineText}`}
						class="senly-prepaid-credits__track"
						><div class="senly-prepaid-credits__indicator" style:width={`${ratio * 100}%`}></div
						></div
					><p class="senly-prepaid-credits__baseline">{baselineText}</p></div
				>{/if}{#if daysText !== null}<p class="senly-prepaid-credits__days">{daysText}</p
				>{/if}{#if tone !== "default"}<p class="senly-prepaid-credits__note"
					>{@render alertIcon()}<span
						><RenderNode
							node={tone === "critical" ? labels.noBalance : labels.lowBalance}
						/></span
					></p
				>{/if}</div
		><div class="senly-prepaid-credits__topup"
			><form
				class="senly-prepaid-credits__form"
				aria-labelledby={formTitleId}
				novalidate
				onsubmit={handleSubmit}
				data-hidden={receipt ? "" : undefined}
				inert={receipt}
				><h3 id={formTitleId} class="senly-prepaid-credits__heading"
					><RenderNode node={labels.topUpTitle} /></h3
				><fieldset class="senly-prepaid-credits__amounts"
					><legend class="senly-prepaid-credits__label"><RenderNode node={labels.amount} /></legend
					>{#if presets.length > 0}<div class="senly-prepaid-credits__presets"
							>{#each presets as value (value)}<label class="senly-prepaid-credits__preset"
									><input
										type="radio"
										class="senly-prepaid-credits__preset-radio"
										name={`${id}-amount`}
										{value}
										checked={choice === String(value)}
										disabled={locked}
										onchange={() => choosePreset(value)}
									/><span class="senly-prepaid-credits__preset-text">{formatMoney(value)}</span
									></label
								>{/each}</div
						>{/if}<div class="senly-prepaid-credits__field"
						><label for={customId} class="senly-prepaid-credits__label"
							><RenderNode node={labels.customAmount} /></label
						><div
							class="senly-prepaid-credits__input-wrap"
							data-active={choice === PREPAID_CUSTOM_AMOUNT ? "" : undefined}
							>{#if moneyFormat.currency}<span class="senly-prepaid-credits__affix" aria-hidden="true"
									>{moneyFormat.currency}</span
								>{/if}<input
								id={customId}
								type="text"
								inputmode="decimal"
								autocomplete="off"
								class="senly-prepaid-credits__input"
								placeholder={labels.customAmountPlaceholder}
								value={customValue}
								disabled={locked}
								aria-invalid={amountError ? true : undefined}
								aria-describedby={amountError ? customErrorId : undefined}
								oninput={(event) => changeCustom(event.currentTarget.value)}
							/></div
						>{#if amountError}<p id={customErrorId} class="senly-prepaid-credits__field-error"
								>{amountError}</p
							>{/if}</div
					></fieldset
				><div class="senly-prepaid-credits__field"
					><label id={networkLabelId} for={networkTriggerId} class="senly-prepaid-credits__label"
						><RenderNode node={labels.network} /></label
					><Select
						value={selectedNetwork.id}
						onValueChange={(next) => {
							if (next) setNetworkId(next);
						}}
						disabled={locked}
						items={networkItems}
						><SelectTrigger
							id={networkTriggerId}
							aria-labelledby={networkLabelId}
							class="senly-prepaid-credits__select"
							><SelectValue class="senly-prepaid-credits__select-value"
								>{#snippet children(value)}{@const option = networks.find(
										(item) => item.id === value,
									)}{#if option}{@render networkOption(option)}{/if}{/snippet}</SelectValue
							></SelectTrigger
						><SelectContent
							>{#each networks as option (option.id)}<SelectItem
									value={option.id}
									label={option.label}
									class="senly-prepaid-credits__select-item">{@render networkOption(option)}</SelectItem
								>{/each}</SelectContent
						></Select
					></div
				><div class="senly-prepaid-credits__field"
					><label for={phoneId} class="senly-prepaid-credits__label"
						><RenderNode node={labels.phone} /></label
					><input
						id={phoneId}
						type="tel"
						inputmode="tel"
						autocomplete="tel"
						class="senly-prepaid-credits__input senly-prepaid-credits__input--boxed"
						placeholder={labels.phonePlaceholder}
						value={phoneNumber}
						disabled={locked}
						aria-invalid={phoneError ? true : undefined}
						aria-describedby={phoneError ? phoneErrorId : undefined}
						oninput={(event) => {
							setPhone(event.currentTarget.value);
							if (phoneError) phoneError = null;
						}}
					/>{#if phoneError}<p id={phoneErrorId} class="senly-prepaid-credits__field-error"
							>{phoneError}</p
						>{/if}</div
				><div class="senly-prepaid-credits__actions"
					><button
						bind:this={submitButton}
						type="submit"
						class="senly-prepaid-credits__submit"
						data-phase={phase}
						aria-disabled={locked ? true : undefined}
						aria-describedby={statusId}
						onfocus={() => {
							submitFocused = true;
						}}
						onblur={(event) => {
							if (event.relatedTarget) submitFocused = false;
						}}
						><span
							class="senly-prepaid-credits__submit-label"
							data-label="idle"
							aria-hidden={phase !== "idle"}
							><RenderNode node={labels.submit} />{#if amount !== null && amount > 0}{" "}<AnimatedNumber
									value={amount}
									{format}
									{locales}
								/>{/if}</span
						><span
							class="senly-prepaid-credits__submit-label"
							data-label="pending"
							aria-hidden={phase !== "pending"}><RenderNode node={labels.processing} /></span
						><span class="senly-prepaid-credits__sr-only" aria-hidden={phase !== "paid"}
							>{labels.succeeded}</span
						><span class="senly-prepaid-credits__submit-icon" aria-hidden="true"
							><span class="senly-prepaid-credits__submit-icon-scale">{@render submitIcon()}</span
							></span
						></button
					><p id={statusId} class="senly-prepaid-credits__sr-only" role="status" aria-live="polite"
						>{#if processing}{approveText}{:else if succeeded}{labels.succeeded}{/if}</p
					><p class="senly-prepaid-credits__sr-only" role="alert"
						>{#if failed}<RenderNode node={failureText} />{/if}</p
					>{#if failed}<p class="senly-prepaid-credits__failed"
							><span aria-hidden="true"><RenderNode node={failureText} /></span
							>{#if onRetry || submitted}<button
									type="button"
									class="senly-prepaid-credits__retry"
									onclick={retry}><RenderNode node={labels.retry} /></button
								>{/if}</p
						>{/if}<!-- The hint and the approval line share one cell, so the form keeps its height while processing. --><div
						class="senly-prepaid-credits__message"
						data-state={processing ? "approve" : "hint"}
						><p class="senly-prepaid-credits__approve" aria-hidden="true">{approveText}</p
						><p class="senly-prepaid-credits__hint" aria-hidden={processing ? true : undefined}
							><RenderNode node={labels.hint} /></p
						></div
					></div
				></form
			>{#if receipt}<div
					bind:this={successElement}
					class="senly-prepaid-credits__success"
					onfocusin={() => {
						focusInReceipt = true;
					}}
					onfocusout={(event) => {
						if (
							event.relatedTarget instanceof Node &&
							!successElement?.contains(event.relatedTarget)
						)
							focusInReceipt = false;
					}}
					><span class="senly-prepaid-credits__badge" aria-hidden="true">{@render checkIcon()}</span
					><h3
						bind:this={successTitleElement}
						class="senly-prepaid-credits__success-title"
						tabindex="-1"><RenderNode node={labels.successTitle} /></h3
					><dl class="senly-prepaid-credits__details"
						>{#if submitted}<div class="senly-prepaid-credits__detail"
								><dt><RenderNode node={labels.amountAdded} /></dt><dd
									>{formatMoney(submitted.request.amount)}</dd
								></div
							>{/if}<div class="senly-prepaid-credits__detail"
							><dt><RenderNode node={labels.newBalance} /></dt><dd
								><AnimatedNumber value={balance} {format} {locales} /></dd
							></div
						>{#if submitted}<div class="senly-prepaid-credits__detail"
								><dt><RenderNode node={labels.paidWith} /></dt><dd>{submitted.networkLabel}</dd
								></div
							>{/if}{#if reference}<div class="senly-prepaid-credits__detail"
								><dt><RenderNode node={labels.reference} /></dt><dd
									class="senly-prepaid-credits__mono"
									translate="no">{reference}</dd
								></div
							>{/if}</dl
					><button type="button" class="senly-prepaid-credits__done" onclick={onDone}
						><RenderNode node={labels.done} /></button
					></div
				>{/if}</div
		></div
	>{#if history}<div class="senly-prepaid-credits__history"
			><h3 id={historyTitleId} class="senly-prepaid-credits__heading"
				><RenderNode node={labels.history} /></h3
			>{#if history.length === 0}<p class="senly-prepaid-credits__empty"
					><RenderNode node={labels.historyEmpty} /></p
				>{:else}<div class="senly-prepaid-credits__scroll"
					><table class="senly-prepaid-credits__table" aria-labelledby={historyTitleId}
					><thead
						><tr
							><th scope="col"><RenderNode node={labels.historyDate} /></th><th scope="col"
								><RenderNode node={labels.historyNetwork} /></th
							><th scope="col" data-align="end"><RenderNode node={labels.historyAmount} /></th><th
								scope="col"
								data-align="end"><RenderNode node={labels.historyStatus} /></th
							></tr
						></thead
					><tbody
						>{#each history as entry (entry.id)}
							{@const option = networks.find((item) => item.id === entry.network)}
							<tr
								><td class="senly-prepaid-credits__date"><RenderNode node={entry.date} /></td><td
									>{#if option}{@render networkOption(option)}{:else}{entry.network}{/if}</td
								><td data-align="end" class="senly-prepaid-credits__money"
									>{formatMoney(entry.amount)}</td
								><td data-align="end"
									><span class="senly-prepaid-credits__status" data-status={entry.status}
										><RenderNode node={labels.topUpStatus[entry.status]} /></span
									></td
								></tr
							>
						{/each}</tbody
					></table
					></div
				>{/if}</div
		>{/if}
</section>

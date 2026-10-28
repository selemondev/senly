<script lang="ts" module>
	import {
		CHECKOUT_DEFAULTS,
		CHECKOUT_RECEIPT_DELAY_MS,
		CHECKOUT_RECEIPT_EXIT_MS,
		checkoutApproveText,
		checkoutDiscountRowIndex,
		type CheckoutFieldErrors,
		checkoutPayment,
		checkoutPayPhase,
		checkoutTermsText,
		defaultCheckoutPaymentMethods,
		fill,
		hasCheckoutFieldErrors,
		NO_CHECKOUT_FIELD_ERRORS,
		selectCheckoutOption,
		validateCheckoutFields,
	} from "@senly/billing-core";

	import type {
		CheckoutNetwork,
		CheckoutPaymentMethod,
		CheckoutProps,
		CheckoutSummaryRow,
	} from "./types.js";
	import { DEFAULT_NETWORKS } from "./DefaultNetworks.svelte";

	export type { CheckoutProps };

	type FieldInput = {
		value: string;
		onChange: (next: string) => void;
		type?: string;
		inputmode?: "email" | "tel" | "text";
		autocomplete: AutoFill;
		placeholder?: string;
	};

	const DEFAULT_PAYMENT_METHODS: CheckoutPaymentMethod[] =
		defaultCheckoutPaymentMethods(DEFAULT_NETWORKS);
</script>

<script lang="ts">
	import { tick, untrack } from "svelte";

	import RenderNode, { type RenderableNode } from "../../internal/RenderNode.svelte";
	import { cn } from "../../ui/cn.js";
	import Select from "../../ui/select.svelte";
	import SelectContent from "../../ui/select-content.svelte";
	import SelectItem from "../../ui/select-item.svelte";
	import SelectTrigger from "../../ui/select-trigger.svelte";
	import SelectValue from "../../ui/select-value.svelte";
	import Money from "./Money.svelte";

	let {
		merchant,
		onBack,
		backLabel = CHECKOUT_DEFAULTS.backLabel,
		product,
		mode = "payment",
		price,
		priceNote,
		items = [],
		summary = [],
		total,
		features = [],
		discount,
		onApplyDiscount,
		onRemoveDiscount,
		discountStatus = "idle",
		discountError,
		discountLabel = CHECKOUT_DEFAULTS.discountLabel,
		discountRowLabel = CHECKOUT_DEFAULTS.discountRowLabel,
		discountPlaceholder = CHECKOUT_DEFAULTS.discountPlaceholder,
		applyLabel = CHECKOUT_DEFAULTS.applyLabel,
		defaultDiscountCode = "",
		discountCode: discountCodeProp = $bindable(),
		onDiscountCodeChange,
		discountOpen: discountOpenProp = $bindable(),
		onDiscountOpenChange,
		discountAppliedMessage = CHECKOUT_DEFAULTS.discountAppliedMessage,
		discountRemovedMessage = CHECKOUT_DEFAULTS.discountRemovedMessage,
		notice,
		status = "idle",
		defaultEmail = "",
		email: emailProp = $bindable(),
		onEmailChange,
		emailLabel = CHECKOUT_DEFAULTS.emailLabel,
		emailPlaceholder = CHECKOUT_DEFAULTS.emailPlaceholder,
		defaultFirstName = "",
		firstName: firstNameProp = $bindable(),
		onFirstNameChange,
		firstNameLabel = CHECKOUT_DEFAULTS.firstNameLabel,
		defaultLastName = "",
		lastName: lastNameProp = $bindable(),
		onLastNameChange,
		lastNameLabel = CHECKOUT_DEFAULTS.lastNameLabel,
		defaultPhoneNumber = "",
		phoneNumber: phoneNumberProp = $bindable(),
		onPhoneNumberChange,
		phoneLabel = CHECKOUT_DEFAULTS.phoneLabel,
		phonePlaceholder = CHECKOUT_DEFAULTS.phonePlaceholder,
		paymentMethods,
		defaultPaymentMethod = "",
		paymentMethod: paymentMethodProp = $bindable(),
		onPaymentMethodChange,
		defaultNetwork = "",
		network: networkProp = $bindable(),
		onNetworkChange,
		networkLabel = CHECKOUT_DEFAULTS.networkLabel,
		allowBusiness = false,
		businessLabel = CHECKOUT_DEFAULTS.businessLabel,
		payLabel,
		onPay,
		processingLabel,
		pendingLabel = CHECKOUT_DEFAULTS.pendingLabel,
		paidLabel = CHECKOUT_DEFAULTS.paidLabel,
		error,
		retryLabel = CHECKOUT_DEFAULTS.retryLabel,
		onRetry,
		successTitle,
		successDescription,
		amountPaidLabel = CHECKOUT_DEFAULTS.amountPaidLabel,
		paymentMethodLabel,
		reference,
		continueLabel = CHECKOUT_DEFAULTS.continueLabel,
		onContinue,
		emailRequiredMessage = CHECKOUT_DEFAULTS.emailRequiredMessage,
		emailInvalidMessage = CHECKOUT_DEFAULTS.emailInvalidMessage,
		firstNameRequiredMessage = CHECKOUT_DEFAULTS.firstNameRequiredMessage,
		lastNameRequiredMessage = CHECKOUT_DEFAULTS.lastNameRequiredMessage,
		requiredMessage = CHECKOUT_DEFAULTS.requiredMessage,
		invalidMessage = CHECKOUT_DEFAULTS.invalidMessage,
		kenyanPhoneMessage = CHECKOUT_DEFAULTS.kenyanPhoneMessage,
		terms,
		footer,
		contactHeading = CHECKOUT_DEFAULTS.contactHeading,
		paymentHeading = CHECKOUT_DEFAULTS.paymentHeading,
		format,
		locales,
		class: className,
	}: CheckoutProps = $props();

	const id = $props.id();
	const titleId = `${id}-title`;
	const statusId = `${id}-status`;
	const discountId = `${id}-discount`;
	const discountPanelId = `${id}-discount-panel`;
	const discountErrorId = `${id}-discount-error`;
	const networkLabelId = `${id}-network-label`;
	const networkTriggerId = `${id}-network`;

	let discountInput = $state<HTMLInputElement>();
	let discountToggle = $state<HTMLButtonElement>();
	let discountRemove = $state<HTMLButtonElement>();
	let discountForm = $state<HTMLDivElement>();
	let discountBlock = $state<HTMLDivElement>();
	let successTitleElement = $state<HTMLHeadingElement>();
	let formElement = $state<HTMLFormElement>();

	// Uncontrolled fields start from their default* prop; every change is written to the bindable so `bind:` works.
	const initial = untrack(() => ({
		discountCode: defaultDiscountCode,
		email: defaultEmail,
		firstName: defaultFirstName,
		lastName: defaultLastName,
		phoneNumber: defaultPhoneNumber,
		paymentMethod: defaultPaymentMethod,
		network: defaultNetwork,
	}));
	const discountCode = $derived(discountCodeProp ?? initial.discountCode);
	const discountOpen = $derived(discountOpenProp ?? false);
	const email = $derived(emailProp ?? initial.email);
	const firstName = $derived(firstNameProp ?? initial.firstName);
	const lastName = $derived(lastNameProp ?? initial.lastName);
	const phoneNumber = $derived(phoneNumberProp ?? initial.phoneNumber);
	const paymentMethod = $derived(paymentMethodProp ?? initial.paymentMethod);
	const network = $derived(networkProp ?? initial.network);

	function setEmail(next: string) {
		if (next === email) return;
		emailProp = next;
		onEmailChange?.(next);
	}
	function setFirstName(next: string) {
		if (next === firstName) return;
		firstNameProp = next;
		onFirstNameChange?.(next);
	}
	function setLastName(next: string) {
		if (next === lastName) return;
		lastNameProp = next;
		onLastNameChange?.(next);
	}
	function setPhone(next: string) {
		if (next === phoneNumber) return;
		phoneNumberProp = next;
		onPhoneNumberChange?.(next);
	}
	function setMethodId(next: string) {
		if (next === paymentMethod) return;
		paymentMethodProp = next;
		onPaymentMethodChange?.(next);
	}
	function setNetworkId(next: string) {
		if (next === network) return;
		networkProp = next;
		onNetworkChange?.(next);
	}
	function setDiscountCode(next: string) {
		if (next === discountCode) return;
		discountCodeProp = next;
		onDiscountCodeChange?.(next);
	}
	function setDiscountOpen(next: boolean) {
		discountOpenProp = next;
		onDiscountOpenChange?.(next);
	}

	const methods = $derived(paymentMethods?.length ? paymentMethods : DEFAULT_PAYMENT_METHODS);
	const selectedMethod = $derived(selectCheckoutOption(methods, paymentMethod)!);
	const networks = $derived(selectedMethod.networks ?? []);
	const selectedNetwork = $derived(selectCheckoutOption(networks, network));
	const networkItems = $derived(
		networks.map((option) => ({ value: option.id, label: option.label })),
	);

	let business = $state(false);
	// What "Paid with" shows, taken at submit so a later network change or a mount at "succeeded" can't misreport it.
	let paidWith = $state<RenderableNode | null>(null);
	let errors = $state<CheckoutFieldErrors>(NO_CHECKOUT_FIELD_ERRORS);

	// Keeps the last applied code and error so their rows can collapse after they clear.
	let shownDiscount = $state(untrack(() => discount));
	let shownError = $state(untrack(() => discountError));
	const failed = $derived(status === "failed");
	// An invalid submit is a new attempt the host never hears about, so the form hides the last failure itself.
	let failureDismissed = $state(false);
	$effect(() => {
		void failed;
		failureDismissed = false;
	});
	const showFailure = $derived(failed && !failureDismissed);
	const failureText = $derived(error ?? CHECKOUT_DEFAULTS.failureMessage);
	// Keeps the last failure so its row can collapse on retry instead of snapping shut.
	let shownFailure = $state<RenderableNode>(untrack(() => failureText));
	$effect(() => {
		if (failed) shownFailure = failureText;
	});
	let announcement = $state("");
	let typing = $state(false);
	let hadDiscount = untrack(() => Boolean(discount));
	// Tracked from focus events because the row holding focus turns inert in the same update that applies or removes the code.
	let focusInDiscount = false;
	const appliedCode = $derived(discount?.code);
	const visibleDiscount = $derived(discount ?? shownDiscount);

	$effect(() => {
		if (discount) shownDiscount = discount;
	});

	// Runs on the code appearing or clearing, not on every new discount object, and before the browser drops
	// focus from the row that went inert.
	$effect.pre(() => {
		const applied = appliedCode !== undefined;
		untrack(() => {
			if (applied === hadDiscount) return;
			hadDiscount = applied;
			announcement = applied ? discountAppliedMessage : discountRemovedMessage;
			const active = document.activeElement;
			const focusWasInside =
				focusInDiscount &&
				(active === null ||
					active === document.body ||
					discountBlock?.contains(active) === true);
			if (applied) setDiscountOpen(false);
			if (focusWasInside) {
				const target = applied ? () => discountRemove : () => discountToggle;
				// The code clears after focus moves so the panel's focusout still sees a code and does not
				// report the close a second time.
				void tick().then(() => {
					target()?.focus();
					if (applied) setDiscountCode("");
				});
			} else if (applied) setDiscountCode("");
		});
	});

	$effect(() => {
		if (!discountError) return;
		const nextError = discountError;
		untrack(() => {
			shownError = nextError;
			const form = discountForm;
			if (!form || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
			form.animate(
				[
					{ transform: "translateX(0)" },
					{ transform: "translateX(-4px)" },
					{ transform: "translateX(4px)" },
					{ transform: "translateX(-2px)" },
					{ transform: "translateX(0)" },
				],
				{ duration: 360, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
			);
		});
	});

	// A code that changes while the input is unfocused (filled by the host) gets a drawn caret so the typing reads.
	$effect(() => {
		const code = discountCode;
		if (!code || document.activeElement === untrack(() => discountInput)) {
			typing = false;
			return;
		}
		typing = true;
		const timer = window.setTimeout(() => (typing = false), 1200);
		return () => clearTimeout(timer);
	});

	function onDocumentPointer(event: PointerEvent) {
		if (!(event.target instanceof Node && discountBlock?.contains(event.target)))
			focusInDiscount = false;
	}

	const processing = $derived(status === "processing");
	const succeeded = $derived(status === "succeeded");
	const phase = $derived(checkoutPayPhase(status));
	let receipt = $state(untrack(() => status === "succeeded"));
	$effect(() => {
		if (!succeeded) {
			receipt = false;
			return;
		}
		const timer = window.setTimeout(() => (receipt = true), CHECKOUT_RECEIPT_DELAY_MS);
		return () => clearTimeout(timer);
	});
	// The receipt stays mounted while it fades out, so the form fades in over it rather than over an empty pane.
	let receiptMounted = $state(untrack(() => receipt));
	$effect(() => {
		if (receipt) {
			receiptMounted = true;
			return;
		}
		const timer = window.setTimeout(() => (receiptMounted = false), CHECKOUT_RECEIPT_EXIT_MS);
		return () => clearTimeout(timer);
	});
	let payFocused = false;
	// The form goes inert as the receipt shows; a keyboard user on Pay lands on the receipt heading instead of <body>.
	$effect(() => {
		if (receipt && payFocused) {
			payFocused = false;
			untrack(() => successTitleElement)?.focus();
		}
	});

	const applying = $derived(discountStatus === "applying");
	const revealOpen = $derived(discountOpen && !discount);
	const showAddDiscount = $derived(!revealOpen && !discount);
	// Once the payment starts, the summary is a record: the discount controls fade out and stop taking input.
	const discountLocked = $derived(processing || succeeded || receipt);
	const methodLocked = $derived(processing || succeeded);
	const subscription = $derived(mode === "subscription");
	const payText = $derived(
		payLabel ?? (subscription ? CHECKOUT_DEFAULTS.subscribeLabel : CHECKOUT_DEFAULTS.payLabel),
	);
	const approveText = $derived(processingLabel ?? checkoutApproveText(phoneNumber));
	const termsText = $derived(terms ?? checkoutTermsText(mode, merchant.name));
	const successText = $derived(
		successTitle ??
			(subscription
				? CHECKOUT_DEFAULTS.subscriptionSuccessTitle
				: CHECKOUT_DEFAULTS.paymentSuccessTitle),
	);

	function handleSubmit(event: SubmitEvent) {
		event.preventDefault();
		if (processing || succeeded) return;
		const values = {
			email,
			firstName,
			lastName,
			phoneNumber,
		};
		const next = validateCheckoutFields(
			values,
			{
				emailRequiredMessage,
				emailInvalidMessage,
				firstNameRequiredMessage,
				lastNameRequiredMessage,
				requiredMessage,
				invalidMessage,
				kenyanPhoneMessage,
			},
			selectedMethod.kind,
			selectedNetwork?.id ?? null,
		);
		const invalid = hasCheckoutFieldErrors(next);
		errors = next;
		failureDismissed = invalid;
		if (invalid) {
			void tick().then(() =>
				formElement
					?.querySelector<HTMLInputElement>('.senly-checkout__input[aria-invalid="true"]')
					?.focus(),
			);
			return;
		}
		onPay?.(
			checkoutPayment(values, {
				business,
				paymentMethod: selectedMethod.id,
				network: selectedNetwork?.id ?? null,
			}),
		);
		paidWith = selectedNetwork?.label ?? selectedMethod.label;
	}

	function retry() {
		errors = NO_CHECKOUT_FIELD_ERRORS;
		onRetry?.();
	}

	function applyDiscount() {
		const code = discountCode.trim();
		if (!code || applying) return;
		onApplyDiscount?.(code);
	}

	function openDiscount() {
		setDiscountOpen(true);
		requestAnimationFrame(() => discountInput?.focus());
	}

	function closeDiscount() {
		setDiscountOpen(false);
		requestAnimationFrame(() => discountToggle?.focus());
	}

	function clearError(key: keyof CheckoutFieldErrors) {
		if (errors[key]) errors = { ...errors, [key]: null };
	}

	const hasDiscount = $derived(Boolean(onApplyDiscount || discount));
	const discountAt = $derived(checkoutDiscountRowIndex(summary));
	const rowsBefore = $derived(summary.slice(0, discountAt));
	const rowsAfter = $derived(summary.slice(discountAt));
	const removeDiscountLabel = $derived(
		fill(CHECKOUT_DEFAULTS.removeDiscountLabel, { code: visibleDiscount?.code ?? "" }),
	);
</script>

<svelte:document onpointerdowncapture={onDocumentPointer} />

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

{#snippet backIcon()}<svg
		viewBox="0 0 16 16"
		width="16"
		height="16"
		fill="none"
		stroke="currentColor"
		stroke-width="1.5"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
		focusable="false"><path d="M12.75 8H3.5M7.5 4 3.5 8l4 4" /></svg
	>{/snippet}

{#snippet infoIcon()}<svg
		viewBox="0 0 16 16"
		width="16"
		height="16"
		fill="none"
		stroke="currentColor"
		stroke-width="1.5"
		stroke-linecap="round"
		aria-hidden="true"
		focusable="false"><circle cx="8" cy="8" r="6.25" /><path d="M8 7.25v3.75M8 4.9v.15" /></svg
	>{/snippet}

{#snippet closeIcon()}<svg
		viewBox="0 0 16 16"
		width="10"
		height="10"
		fill="none"
		stroke="currentColor"
		stroke-width="1.75"
		stroke-linecap="round"
		aria-hidden="true"
		focusable="false"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" /></svg
	>{/snippet}

{#snippet phoneIcon()}<svg
		viewBox="0 0 16 16"
		width="16"
		height="16"
		fill="none"
		stroke="currentColor"
		stroke-width="1.5"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
		focusable="false"
		><rect x="4.25" y="1.75" width="7.5" height="12.5" rx="1.75" /><path
			d="M7.25 11.5h1.5"
		/></svg
	>{/snippet}

{#snippet tagIcon()}<svg
		viewBox="0 0 16 16"
		width="12"
		height="12"
		fill="none"
		stroke="currentColor"
		stroke-width="1.5"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
		focusable="false"
		><path
			d="M2.25 8.4V3.25a1 1 0 0 1 1-1H8.4a1 1 0 0 1 .7.3l4.6 4.6a1 1 0 0 1 0 1.4l-5.15 5.15a1 1 0 0 1-1.4 0l-4.6-4.6a1 1 0 0 1-.3-.7Z"
		/><circle cx="5.5" cy="5.5" r="0.9" fill="currentColor" stroke="none" /></svg
	>{/snippet}

{#snippet payIcon()}<svg
		class="senly-checkout__pay-ring"
		viewBox="0 0 16 16"
		fill="none"
		stroke="currentColor"
		stroke-width="1"
		stroke-linecap="round"
		aria-hidden="true"
		focusable="false"><circle class="senly-checkout__pay-arc" cx="8" cy="8" r="7" /></svg
	><svg
		class="senly-checkout__pay-tick"
		viewBox="0 0 16 16"
		fill="none"
		stroke="currentColor"
		stroke-width="1"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
		focusable="false"
		><path class="senly-checkout__pay-check" d="M5.25 8.25l1.9 1.9 3.6-3.9" /></svg
	>{/snippet}

{#snippet networkOption(option: CheckoutNetwork)}<span class="senly-checkout__network"
		>{#if option.logo}<span class="senly-checkout__network-logo" aria-hidden="true"
				><RenderNode node={option.logo} /></span
			>{/if}<span class="senly-checkout__network-label">{option.label}</span></span
	>{/snippet}

{#snippet field(key: keyof CheckoutFieldErrors, label: RenderableNode, input: FieldInput)}
	{@const inputId = `${id}-${key}`}
	{@const errorId = `${inputId}-error`}
	{@const message = errors[key]}
	<div class="senly-checkout__field"
		><label for={inputId} class="senly-checkout__label"><RenderNode node={label} /></label
		><input
			id={inputId}
			type={input.type ?? "text"}
			inputmode={input.inputmode}
			autocomplete={input.autocomplete}
			placeholder={input.placeholder}
			spellcheck={input.type === "email" ? false : undefined}
			class="senly-checkout__input"
			value={input.value}
			disabled={processing}
			aria-invalid={message ? true : undefined}
			aria-describedby={message ? errorId : undefined}
			oninput={(event) => {
				input.onChange(event.currentTarget.value);
				clearError(key);
			}}
		/>{#if message}<p id={errorId} class="senly-checkout__field-error">{message}</p>{/if}</div
	>
{/snippet}

{#snippet summaryRow(row: CheckoutSummaryRow[])}
	{#each row as item, index (index)}<div
			class="senly-checkout__row"
			data-emphasis={item.emphasis ? "" : undefined}
			><dt><RenderNode node={item.label} /></dt><dd><Money value={item.value} {format} {locales} /></dd></div
		>{/each}
{/snippet}

<section class={cn("senly-checkout", className)} data-status={status} aria-labelledby={titleId}>
	<div class="senly-checkout__layout">
		<div class="senly-checkout__order"
			><header class="senly-checkout__merchant"
				>{#if onBack}<button
						type="button"
						class="senly-checkout__back"
						aria-label={backLabel}
						onclick={onBack}>{@render backIcon()}</button
					>{/if}{#if merchant.logo}<span class="senly-checkout__logo"
						><RenderNode node={merchant.logo} /></span
					>{/if}<span class="senly-checkout__merchant-name" title={merchant.name}
						>{merchant.name}</span
					></header
			><div
				class="senly-checkout__summary"
				data-thumbs={items.some((item) => item.image) ? "" : undefined}
				><div class="senly-checkout__headline"
					><h2 id={titleId} class="senly-checkout__title"
						>{#if subscription}Subscribe to <RenderNode node={product.name} />{:else}<RenderNode
								node={product.name}
							/>{/if}</h2
					><p class="senly-checkout__price"
						><span class="senly-checkout__price-value"
							><Money value={price} {format} {locales} /></span
						>{#if priceNote}<span class="senly-checkout__price-note"
								><RenderNode node={priceNote} /></span
							>{/if}</p
					>{#if product.description}<p class="senly-checkout__description"
							><RenderNode node={product.description} /></p
						>{/if}</div
				>{#if items.length > 0}<ul class="senly-checkout__items"
						>{#each items as item, index (index)}<li class="senly-checkout__item"
								>{#if item.image}<span class="senly-checkout__thumb"
										><RenderNode node={item.image} /></span
									>{/if}<div class="senly-checkout__item-body"
									><span class="senly-checkout__item-name"
										><RenderNode node={item.name} /></span
									>{#if item.description || item.quantity}<span class="senly-checkout__item-meta"
											><RenderNode node={item.description} />{#if item.description && item.quantity}{" · "}{/if}{#if item.quantity}{fill(
													CHECKOUT_DEFAULTS.quantityLabel,
													{ quantity: item.quantity },
												)}{/if}</span
										>{/if}</div
								><span class="senly-checkout__item-amount"
									><Money value={item.amount} {format} {locales} /></span
								></li
							>{/each}</ul
					>{/if}{#if summary.length > 0 || hasDiscount}<div class="senly-checkout__totals"
						>{#if rowsBefore.length > 0}<dl class="senly-checkout__rows"
								>{@render summaryRow(rowsBefore)}</dl
							>{/if}{#if hasDiscount}<div
								bind:this={discountBlock}
								class="senly-checkout__discount"
								data-locked={discountLocked ? "" : undefined}
								onfocusin={() => {
									focusInDiscount = true;
								}}
								onfocusout={(event) => {
									const next = event.relatedTarget;
									if (next instanceof Node && !event.currentTarget.contains(next))
										focusInDiscount = false;
								}}
								><p class="senly-checkout__sr-only" role="status" aria-live="polite"
									>{announcement}</p
								>{#if onApplyDiscount}<div
										class="senly-checkout__collapse"
										data-open={showAddDiscount ? "" : undefined}
										inert={!showAddDiscount || discountLocked}
										><div class="senly-checkout__collapse-inner"
											><div class="senly-checkout__discount-row"
												><button
													bind:this={discountToggle}
													type="button"
													class="senly-checkout__pill senly-checkout__discount-toggle"
													aria-expanded={revealOpen}
													aria-controls={discountPanelId}
													onclick={openDiscount}
													>{@render tagIcon()}<RenderNode node={discountLabel} /></button
												></div
											></div
										></div
									><div
										id={discountPanelId}
										class="senly-checkout__collapse"
										data-open={revealOpen ? "" : undefined}
										inert={!revealOpen || discountLocked}
										onfocusout={(event) => {
											const next = event.relatedTarget;
											if (
												!discountCode.trim() &&
												!(next instanceof Node && event.currentTarget.contains(next))
											)
												setDiscountOpen(false);
										}}
										><div class="senly-checkout__collapse-inner"
											><div bind:this={discountForm} class="senly-checkout__discount-form"
												><div class="senly-checkout__discount-field"
													><label for={discountId} class="senly-checkout__sr-only"
														>{discountPlaceholder}</label
													><input
														bind:this={discountInput}
														id={discountId}
														class="senly-checkout__input senly-checkout__input--discount"
														placeholder={discountPlaceholder}
														value={discountCode}
														readonly={applying}
														autocomplete="off"
														spellcheck={false}
														aria-invalid={discountError ? true : undefined}
														aria-describedby={discountError ? discountErrorId : undefined}
														oninput={(event) => setDiscountCode(event.currentTarget.value)}
														onkeydown={(event) => {
															if (event.key === "Enter") {
																event.preventDefault();
																applyDiscount();
															}
															if (event.key === "Escape") closeDiscount();
														}}
													/><span
														class="senly-checkout__ghost"
														data-on={typing && !applying ? "" : undefined}
														aria-hidden="true"
														><span class="senly-checkout__ghost-text">{discountCode}</span><span
															class="senly-checkout__caret"
														></span></span
													></div
												><button
													type="button"
													class="senly-checkout__apply"
													data-busy={applying ? "" : undefined}
													aria-busy={applying || undefined}
													disabled={!discountCode.trim() && !applying}
													onclick={applyDiscount}
													><span class="senly-checkout__swap senly-checkout__swap--label"
														><RenderNode node={applyLabel} /></span
													><span
														class="senly-checkout__swap senly-checkout__swap--busy"
														aria-hidden="true"><span class="senly-checkout__spinner"></span></span
													></button
												></div
											><p class="senly-checkout__sr-only" role="alert"
												><RenderNode node={discountError} /></p
											><div
												class="senly-checkout__collapse"
												data-open={discountError ? "" : undefined}
												><div class="senly-checkout__collapse-inner"
													><p
														id={discountErrorId}
														class="senly-checkout__discount-error"
														aria-hidden="true"><RenderNode node={discountError ?? shownError} /></p
													></div
												></div
											></div
										></div
									>{/if}{#if onApplyDiscount || visibleDiscount}<div
										class="senly-checkout__collapse"
										data-open={discount ? "" : undefined}
										inert={!discount}
										aria-hidden={discount ? undefined : true}
										><div class="senly-checkout__collapse-inner"
											><div class="senly-checkout__discount-row"
												><div class="senly-checkout__discount-code" inert={discountLocked}
													><span class="senly-checkout__pill senly-checkout__chip"
														>{@render tagIcon()}<span class="senly-checkout__sr-only"
															><RenderNode node={discountRowLabel} />{" "}</span
														><span
															class="senly-checkout__chip-code"
															translate="no"
															title={visibleDiscount?.code}
															>{visibleDiscount?.code}</span
														>{#if onRemoveDiscount}<button
																bind:this={discountRemove}
																type="button"
																class="senly-checkout__chip-remove"
																aria-label={removeDiscountLabel}
																onclick={() => onRemoveDiscount?.()}>{@render closeIcon()}</button
															>{/if}</span
													>{#if visibleDiscount?.label}<span class="senly-checkout__discount-label"
															><RenderNode node={visibleDiscount.label} /></span
														>{/if}</div
												><span class="senly-checkout__discount-amount"
													>{#if visibleDiscount}<Money
															value={visibleDiscount.amount}
															{format}
															{locales}
														/>{/if}</span
												></div
											></div
										></div
									>{/if}</div
							>{/if}{#if rowsAfter.length > 0}<dl class="senly-checkout__rows"
								>{@render summaryRow(rowsAfter)}</dl
							>{/if}</div
					>{/if}{#if features.length > 0}<ul class="senly-checkout__features"
						>{#each features as feature, index (index)}<li
								>{@render checkIcon()}<span><RenderNode node={feature} /></span></li
							>{/each}</ul
					>{/if}</div
			></div
		><div class="senly-checkout__main"
			><div class="senly-checkout__pane"
				><form
					bind:this={formElement}
					class="senly-checkout__form"
					novalidate
					onsubmit={handleSubmit}
					data-hidden={receipt ? "" : undefined}
					inert={receipt}
					aria-hidden={receipt ? true : undefined}
					>{#if notice}<div class="senly-checkout__notice"
							>{@render infoIcon()}<div class="senly-checkout__notice-body"
								><p class="senly-checkout__notice-title"><RenderNode node={notice.title} /></p
								>{#if notice.description}<p class="senly-checkout__notice-text"
										><RenderNode node={notice.description} /></p
									>{/if}{#if notice.action}<a
										class="senly-checkout__link"
										href={notice.action.href}><RenderNode node={notice.action.label} /></a
									>{/if}</div
							></div
						>{/if}<fieldset class="senly-checkout__section"
						><legend class="senly-checkout__heading"><RenderNode node={contactHeading} /></legend
						>{@render field("email", emailLabel, {
							value: email,
							onChange: setEmail,
							type: "email",
							inputmode: "email",
							autocomplete: "email",
							placeholder: emailPlaceholder,
						})}{@render field("firstName", firstNameLabel, {
							value: firstName,
							onChange: setFirstName,
							autocomplete: "given-name",
						})}{@render field("lastName", lastNameLabel, {
							value: lastName,
							onChange: setLastName,
							autocomplete: "family-name",
						})}</fieldset
					><fieldset class="senly-checkout__section"
						><legend class="senly-checkout__heading"><RenderNode node={paymentHeading} /></legend
						><div class="senly-checkout__methods"
							>{#each methods as method (method.id)}
								{@const selected = method.id === selectedMethod.id}
								{@const icon = method.icon ?? (method.kind === "mobile-money" ? phoneIcon : null)}
								{@const logos = method.networks?.filter((option) => option.logo) ?? []}
								<div class="senly-checkout__method" data-selected={selected ? "" : undefined}
									><label class="senly-checkout__method-header"
										><input
											type="radio"
											class="senly-checkout__method-radio"
											name={`${id}-method`}
											value={method.id}
											checked={selected}
											disabled={methodLocked}
											onchange={() => setMethodId(method.id)}
										/>{#if icon}<span class="senly-checkout__method-icon"
												><RenderNode node={icon} /></span
											>{/if}<span class="senly-checkout__method-label"
											><RenderNode node={method.label} /></span
										>{#if logos.length > 0}<span class="senly-checkout__method-logos" aria-hidden="true"
												>{#each logos as option (option.id)}<span class="senly-checkout__method-logo"
														><RenderNode node={option.logo} /></span
													>{/each}</span
											>{/if}</label
									>{#if selected}<div class="senly-checkout__method-body"
											>{#if selectedNetwork}<div class="senly-checkout__field"
													><label
														id={networkLabelId}
														for={networkTriggerId}
														class="senly-checkout__label"><RenderNode node={networkLabel} /></label
													><Select
														value={selectedNetwork.id}
														onValueChange={(next) => {
															if (next) setNetworkId(next);
														}}
														disabled={methodLocked}
														items={networkItems}
														><SelectTrigger
															id={networkTriggerId}
															aria-labelledby={networkLabelId}
															class="senly-checkout__select"
															><SelectValue class="senly-checkout__select-value"
																>{#snippet children(value)}{@const option = networks.find(
																		(item) => item.id === value,
																	)}{#if option}{@render networkOption(option)}{/if}{/snippet}</SelectValue
															></SelectTrigger
														><SelectContent
															>{#each networks as option (option.id)}<SelectItem
																	value={option.id}
																	label={option.label}
																	class="senly-checkout__select-item"
																	>{@render networkOption(option)}</SelectItem
																>{/each}</SelectContent
														></Select
													></div
												>{/if}{@render field("phone", phoneLabel, {
												value: phoneNumber,
												onChange: setPhone,
												type: "tel",
												inputmode: "tel",
												autocomplete: "tel",
												placeholder: phonePlaceholder,
											})}</div
										>{/if}</div
								>
							{/each}</div
						>{#if allowBusiness}<label class="senly-checkout__check"
								><input type="checkbox" bind:checked={business} disabled={processing} /><span
									><RenderNode node={businessLabel} /></span
								></label
							>{/if}</fieldset
					><div class="senly-checkout__submit"
						><button
							type="submit"
							class="senly-checkout__pay"
							data-phase={phase}
							aria-disabled={processing || succeeded ? true : undefined}
							onfocus={() => {
								payFocused = true;
							}}
							onblur={(event) => {
								if (event.relatedTarget) payFocused = false;
							}}
							aria-describedby={statusId}
							><span
								class="senly-checkout__pay-label"
								data-pay-label="idle"
								aria-hidden={phase !== "idle"}><RenderNode node={payText} /></span
							><span
								class="senly-checkout__pay-label"
								data-pay-label="pending"
								aria-hidden={phase !== "pending"}><RenderNode node={pendingLabel} /></span
							><span class="senly-checkout__sr-only" aria-hidden={phase !== "paid"}
								><RenderNode node={paidLabel} /></span
							><span class="senly-checkout__pay-icon" aria-hidden="true"
								><span class="senly-checkout__pay-icon-scale">{@render payIcon()}</span></span
							></button
						><p id={statusId} class="senly-checkout__sr-only" role="status" aria-live="polite"
							>{#if processing}<RenderNode node={approveText} />{:else if succeeded}<RenderNode
									node={successText}
								/>{/if}</p
						><!-- The failure sits above the terms so the mandate stays on screen during a retry; its row animates its height. --><p
							class="senly-checkout__sr-only"
							role="alert"
							>{#if showFailure}<RenderNode node={failureText} />{/if}</p
						><div class="senly-checkout__collapse" data-open={showFailure ? "" : undefined} inert={!showFailure}
							><div class="senly-checkout__collapse-inner"
								><p class="senly-checkout__failed"
									><span aria-hidden="true"
										><RenderNode node={showFailure ? failureText : shownFailure} /></span
									>{#if onRetry}<button type="button" class="senly-checkout__retry" onclick={retry}
											><RenderNode node={retryLabel} /></button
										>{/if}</p
								></div
							></div
						><!-- The approval line and the terms share one cell, so the form never changes height while processing. --><div
							class="senly-checkout__message"
							data-state={processing ? "approve" : "terms"}
							><p class="senly-checkout__approve" aria-hidden="true" inert={!processing}
								><RenderNode node={approveText} /></p
							>{#if termsText}<p
									class="senly-checkout__terms"
									aria-hidden={processing ? true : undefined}
									inert={processing}><RenderNode node={termsText} /></p
								>{/if}</div
						></div
					></form
				>{#if receipt || receiptMounted}<div
						class="senly-checkout__success"
						aria-hidden={receipt ? undefined : true}
						data-hidden={receipt ? undefined : ""}
						inert={!receipt}
						><span class="senly-checkout__badge" aria-hidden="true">{@render checkIcon()}</span
						><div class="senly-checkout__success-head"
							><h3
								bind:this={successTitleElement}
								class="senly-checkout__success-title"
								tabindex="-1"><RenderNode node={successText} /></h3
							>{#if successDescription}<p class="senly-checkout__success-description"
									><RenderNode node={successDescription} /></p
								>{/if}</div
						><dl class="senly-checkout__details"
							><div class="senly-checkout__detail"
								><dt><RenderNode node={amountPaidLabel} /></dt><dd
									><Money value={total} {format} {locales} /></dd
								></div
							><div class="senly-checkout__detail"
								><dt>{CHECKOUT_DEFAULTS.paidWithLabel}</dt><dd
									><RenderNode node={paymentMethodLabel ?? paidWith ?? selectedMethod.label} /></dd
								></div
							>{#if reference}<div class="senly-checkout__detail"
									><dt>{CHECKOUT_DEFAULTS.referenceLabel}</dt><dd
										class="senly-checkout__mono"
										translate="no"><RenderNode node={reference} /></dd
									></div
								>{/if}</dl
						><button type="button" class="senly-checkout__continue" onclick={onContinue}
							><RenderNode node={continueLabel} /></button
						></div
					>{/if}</div
			><footer class="senly-checkout__footer"
				>{#if footer !== undefined && footer !== null}<RenderNode node={footer} />{:else}<span
						>Powered by <strong>Senly</strong></span
					>{/if}</footer
			></div
		>
	</div>
</section>

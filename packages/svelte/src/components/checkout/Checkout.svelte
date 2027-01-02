<script lang="ts" module>
	import {
		CHECKOUT_DEFAULTS,
		type CheckoutPayInput,
		createCheckoutSubmission,
		type CheckoutSubmissionSuccess,
		type CheckoutSubmissionUpdate,
		type CheckoutPaymentOption,
		checkoutMethodLabel,
		hostedCheckoutMethod,
		checkoutProcessingMessage,
		checkoutClockOffset,
		checkoutPromptWait,
		checkoutDiscountRowIndex,
		checkoutFocusLost,
		type CheckoutFieldErrors,
		checkoutFlowMachine,
		checkoutPayment,
		checkoutTermsText,
		checkoutOrderView,
		defaultCheckoutPaymentMethods,
		fill,
		hasCheckoutFieldErrors,
		NO_CHECKOUT_FIELD_ERRORS,
		PAYMENT_FLOW_STATUS_EVENT,
		paymentFlowView,
		isAbortError,
		isSafeHref,
		savedCheckoutPaymentMethods,
		selectCheckoutOption,
		stablecoinAssetLogo,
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

	function clientPaymentMethods(
		options: readonly CheckoutPaymentOption[],
	): CheckoutPaymentMethod[] {
		const methods: CheckoutPaymentMethod[] = [];
		for (const option of options) {
			if (option.type === "free") {
				methods.push({ id: "free", kind: "free", label: CHECKOUT_DEFAULTS.noPaymentRequiredTitle, currency: option.currency });
				continue;
			}
			if (option.type === "hosted") {
				methods.push(hostedCheckoutMethod(option));
				continue;
			}
			const kind = option.type === "mobile_money" ? "mobile-money" : "stablecoin";
			if (methods.some((method) => method.kind === kind)) continue;
			const label = checkoutMethodLabel(
				{
					label:
						kind === "mobile-money"
							? CHECKOUT_DEFAULTS.mobileMoneyLabel
							: CHECKOUT_DEFAULTS.stablecoinLabel,
					currency: option.currency,
				},
				options,
			);
			methods.push(
				option.type === "mobile_money"
					? {
							id: kind,
							kind,
							label,
							currency: option.currency,
							networks: option.networks.map((network) => ({
								id: network.id,
								label: network.name,
								logo: DEFAULT_NETWORKS.find((known) => known.id === network.id)?.logo,
							})),
						}
					: { id: kind, kind, label, currency: option.currency },
			);
		}
		return methods;
	}
</script>

<script lang="ts">
	import { tick, untrack } from "svelte";

	import { useMachineActor } from "../../internal/machine-actor.svelte.js";
	import RenderNode, { type RenderableNode } from "../../internal/RenderNode.svelte";
	import { cn } from "@senly/ui/svelte";
	import { RadioGroup, RadioGroupItem } from "@senly/ui/svelte/radio-group";
	import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@senly/ui/svelte/select";
	import Money from "./Money.svelte";
	import { useClientSnapshot } from "./stablecoin/client-snapshot.svelte.js";
	import LogoMark from "./stablecoin/LogoMark.svelte";
	import MethodCollapse from "./stablecoin/MethodCollapse.svelte";
	import StablecoinPayment, { type StablecoinReceipt } from "./stablecoin/StablecoinPayment.svelte";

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
		savedMethods,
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
		promptExpiresAt,
		pendingLabel = CHECKOUT_DEFAULTS.pendingLabel,
		paidLabel = CHECKOUT_DEFAULTS.paidLabel,
		error,
		retryLabel,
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
		nonce,
		class: className,
		client,
		lineItemImages,
		wallets = [],
		checkWalletBalance = false,
		fundingLinks,
		onCurrencyChange,
		currencySwitchErrorMessage = CHECKOUT_DEFAULTS.currencySwitchFailedMessage,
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

	const clientSnapshot = useClientSnapshot(() => client);
	const clientOptions = $derived(clientSnapshot.current?.options);
	const alreadyComplete = $derived(clientOptions?.reason === "complete");
	const clientMethods = $derived(
		clientOptions?.status === "ready" ? clientPaymentMethods(clientOptions.value) : null,
	);
	const prefill = $derived(clientSnapshot.current?.totals?.invoicePrefill);
	const savedRows = $derived(savedCheckoutPaymentMethods(prefill?.savedMethod ? [prefill.savedMethod] : savedMethods));
	const optionsLoading = $derived(client !== undefined && clientOptions?.status === "loading");
	const optionsUnavailable = $derived(
		client !== undefined && !optionsLoading && !clientMethods?.length && savedRows.length === 0,
	);
	const baseMethods = $derived(
		client !== undefined
			? (clientMethods ?? [])
			: paymentMethods?.length
				? paymentMethods
				: DEFAULT_PAYMENT_METHODS,
	);
	const methods = $derived(
		savedRows.length > 0 ? [...savedRows, ...baseMethods] : baseMethods,
	);
	const sessionCurrency = $derived(clientSnapshot.current?.currency ?? null);
	const currencyMethods = $derived(
		sessionCurrency
			? methods.filter((method) => !method.currency || method.currency === sessionCurrency)
			: methods,
	);
	const selectedMethod = $derived(
		selectCheckoutOption(currencyMethods.length ? currencyMethods : methods, paymentMethod) ??
			DEFAULT_PAYMENT_METHODS[0]!,
	);
	let switchingTo = $state<string | null>(null);
	let switchFailed = $state(false);
	let stablecoinLocked = $state(false);
	const stablecoinSelected = $derived(
		selectedMethod.kind === "stablecoin" && switchingTo === null,
	);
	const assetLogos = $derived.by(() => {
		const option = clientOptions?.value.find((entry) => entry.type === "stablecoin");
		const symbols = new Set(
			option?.networks.flatMap((entry) => entry.assets.map((asset) => asset.symbol)) ?? [],
		);
		return [...symbols].flatMap((symbol) => {
			const logo = stablecoinAssetLogo(symbol);
			return logo ? [{ symbol, logo }] : [];
		});
	});
	const networks = $derived(selectedMethod.networks ?? []);
	const selectedNetwork = $derived(selectCheckoutOption(networks, network));
	let promptEnded = $state(false);
	const networkItems = $derived(
		networks.map((option) => ({ value: option.id, label: option.label })),
	);

	let business = $state(false);
	let paidWith = $state<RenderableNode | null>(null);
	let stablecoinReceipt = $state<StablecoinReceipt | null>();
	let clientSuccess = $state<CheckoutSubmissionSuccess>();
	const clientReference = $derived(clientSuccess?.reference);
	const noPaymentRequired = $derived(stablecoinReceipt === null || clientSuccess?.noPaymentRequired === true);
	let errors = $state<CheckoutFieldErrors>(NO_CHECKOUT_FIELD_ERRORS);

	let shownDiscount = $state(untrack(() => discount));
	let shownError = $state(untrack(() => discountError));
	const submission = createCheckoutSubmission();
	$effect(() => {
		void client;
		return submission.reset;
	});
	$effect(() => {
		void phoneNumber;
		void email;
		void firstName;
		void lastName;
		void selectedNetwork?.id;
		void selectedMethod.id;
		void sessionCurrency;
		submission.invalidate();
	});
	function updateSubmission(update: CheckoutSubmissionUpdate) {
		promptEnded = update.type === "HOST_FAILED" && update.promptEnded;
		if (update.type === "HOST_SUCCEEDED") clientSuccess = update;
		flowActor.send({ type: update.type });
	}
	const flowActor = useMachineActor(
		checkoutFlowMachine,
		untrack(() => ({ status: client ? "idle" : status })),
		(event) => {
			if (event.type === "retry") {
				if (client) {
					if (!submission.retry(client, updateSubmission)) submitCurrentForm();
					return;
				}
				onRetry?.();
				return;
			}
			paidWith = selectedNetwork?.label ?? selectedMethod.label;
			if (
				client &&
				submission.pay(
					client,
					event.request,
					selectedMethod.kind === "saved" ? selectedMethod.id : null,
					updateSubmission,
				)
			) return;
			onPay?.(event.request);
		},
	);
	$effect.pre(() => {
		if (!client) flowActor.send(PAYMENT_FLOW_STATUS_EVENT[status]);
	});
	$effect(()=>{if(client && clientOptions?.pending)submission.resume(client,updateSubmission);});
	const mobileAttempt = $derived(
		clientSnapshot.current?.attempt?.type === "mobile_money" ? clientSnapshot.current.attempt : null,
	);
	const flow = $derived(paymentFlowView(flowActor.snapshot));
	const failed = $derived(flow.status === "failed");
	const showFailure = $derived(flow.failureShown);
	const networkName = $derived(selectedNetwork?.label ?? CHECKOUT_DEFAULTS.mobileMoneyLabel);
	const failureText = $derived(
		error ??
			(promptEnded
				? fill(CHECKOUT_DEFAULTS.promptNotConfirmedMessage, { network: networkName })
				: CHECKOUT_DEFAULTS.failureMessage),
	);
	const retryText = $derived(
		retryLabel ??
			(promptEnded
				? CHECKOUT_DEFAULTS.resendPromptLabel
				: CHECKOUT_DEFAULTS.retryLabel),
	);
	let shownFailure = $state<RenderableNode>(untrack(() => failureText));
	$effect(() => {
		if (failed) shownFailure = failureText;
	});
	let announcement = $state("");
	let typing = $state(false);
	let hadDiscount = untrack(() => Boolean(discount));
	let focusInDiscount = false;
	const appliedCode = $derived(discount?.code);
	const visibleDiscount = $derived(discount ?? shownDiscount);

	$effect(() => {
		if (discount) shownDiscount = discount;
	});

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

	const processing = $derived(flow.status === "processing");
	const succeeded = $derived(flow.status === "succeeded");
	const { phase, receiptMounted } = $derived(flow);
	const locked = $derived(alreadyComplete || flow.locked);
	const receipt = $derived(alreadyComplete || flow.receipt);
	$effect(() => {
		if (receipt && untrack(() => checkoutFocusLost(formElement ?? null)))
			untrack(() => successTitleElement)?.focus();
	});

	const applying = $derived(discountStatus === "applying");
	const revealOpen = $derived(discountOpen && !discount);
	const showAddDiscount = $derived(!revealOpen && !discount);
	const subscription = $derived(mode === "subscription");
	const payText = $derived(
		payLabel ?? (subscription ? CHECKOUT_DEFAULTS.subscribeLabel : selectedMethod.provider?.action ?? CHECKOUT_DEFAULTS.payLabel),
	);
	const processingMessage = $derived(
		checkoutProcessingMessage(selectedMethod.kind, phoneNumber, clientSnapshot.current),
	);
	const approveText = $derived(processingLabel ?? processingMessage.text);
	const promptPending = $derived(processing && processingMessage.phonePrompt);
	const promptWindow = $derived(
		!promptPending
			? null
			: client
				? mobileAttempt?.stage === "awaiting_approval" && mobileAttempt.expiresAt !== null
					? { expiresAt: mobileAttempt.expiresAt, serverTime: mobileAttempt.serverTime }
					: null
				: promptExpiresAt
					? { expiresAt: promptExpiresAt, serverTime: null }
					: null,
	);
	const promptExpiresAtValue = $derived(promptWindow?.expiresAt ?? null);
	const promptServerTime = $derived(promptWindow?.serverTime ?? null);
	const promptClockOffsetMs = $derived(checkoutClockOffset(promptServerTime, Date.now()));
	let promptNow = $state(Date.now());
	$effect(() => {
		if (promptExpiresAtValue === null) return;
		promptNow = Date.now();
		const timer = window.setInterval(() => (promptNow = Date.now()), 1000);
		return () => window.clearInterval(timer);
	});
	const promptWait = $derived(
		promptExpiresAtValue === null
			? null
			: checkoutPromptWait({
					expiresAt: promptExpiresAtValue,
					clockOffsetMs: promptClockOffsetMs,
					now: promptNow,
				}),
	);
	const promptHint = $derived(
		promptPending ? fill(CHECKOUT_DEFAULTS.promptPinHint, { network: networkName }) : null,
	);
	const promptTimeText = $derived(
		promptWait?.kind === "counting"
			? fill(CHECKOUT_DEFAULTS.promptTimeLeftLabel, { time: promptWait.time })
			: promptWait?.kind === "confirming"
				? fill(CHECKOUT_DEFAULTS.promptConfirmingLabel, { network: networkName })
				: null,
	);
	const termsText = $derived(terms ?? checkoutTermsText(mode, merchant?.name));
	const successText = $derived(
		alreadyComplete ? CHECKOUT_DEFAULTS.checkoutCompleteTitle : successTitle ??
			(noPaymentRequired
				? CHECKOUT_DEFAULTS.noPaymentRequiredTitle
				: subscription
					? CHECKOUT_DEFAULTS.subscriptionSuccessTitle
					: CHECKOUT_DEFAULTS.paymentSuccessTitle),
	);

	function submitCurrentForm() {
		if (locked || stablecoinSelected || switchingTo !== null) return;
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
			Boolean(prefill),
		);
		const invalid = hasCheckoutFieldErrors(next);
		errors = next;
		if (invalid) {
			flowActor.send({ type: "SUBMIT_INVALID" });
			focusFirstInvalid();
			return;
		}
		flowActor.send({
			type: "PAY",
			request: checkoutPayment(values, {
				business,
				paymentMethod: selectedMethod.id,
				network: selectedNetwork?.id ?? null,
			}),
		});
	}

	function handleSubmit(event: SubmitEvent) {
		event.preventDefault();
		submitCurrentForm();
	}

	function focusFirstInvalid() {
		void tick().then(() =>
			formElement
				?.querySelector<HTMLInputElement>('.senly-checkout__input[aria-invalid="true"]')
				?.focus(),
		);
	}

	function validateContact(): CheckoutPayInput["customer"] | null {
		const next = validateCheckoutFields(
			{ email, firstName, lastName, phoneNumber },
			{
				emailRequiredMessage,
				emailInvalidMessage,
				firstNameRequiredMessage,
				lastNameRequiredMessage,
				requiredMessage,
				invalidMessage,
				kenyanPhoneMessage,
			},
			"stablecoin",
			null,
		);
		errors = next;
		if (!hasCheckoutFieldErrors(next)) return { email, firstName, lastName };
		focusFirstInvalid();
		return null;
	}

	function chooseMethod(method: CheckoutPaymentMethod) {
		switchFailed = false;
		const currency = method.currency;
		if (!client || !currency || currency === sessionCurrency) {
			setMethodId(method.id);
			return;
		}
		switchingTo = method.id;
		client.switchCurrency(currency).then(
			() => {
				switchingTo = null;
				setMethodId(method.id);
				onCurrencyChange?.(currency);
			},
			(error) => {
				switchingTo = null;
				if (!isAbortError(error)) switchFailed = true;
			},
		);
	}

	function retry() {
		errors = NO_CHECKOUT_FIELD_ERRORS;
		flowActor.send({
			type: "RETRY",
			hostRetries: onRetry !== undefined || client !== undefined,
		});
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

	const orderView = $derived(
		checkoutOrderView(
			client !== undefined,
			clientSnapshot.current?.options.status,
			clientSnapshot.current?.totals,
			lineItemImages,
		),
	);
	const serverDisplay = $derived(orderView.status === "server" ? orderView.display : null);
	const fromProps = $derived(orderView.status === "props");
	const displayFormat = $derived(serverDisplay?.format ?? format);
	const displayPrice = $derived(fromProps ? price : serverDisplay?.price);
	const displayTotal = $derived(fromProps ? total : serverDisplay?.total);
	const displayItems = $derived(fromProps ? items : (serverDisplay?.items ?? []));
	const displaySummary = $derived(fromProps ? summary : (serverDisplay?.summary ?? []));
	const orderTitle = $derived(product?.name ?? serverDisplay?.title ?? CHECKOUT_DEFAULTS.orderTitle);
	const hasDiscount = $derived(!alreadyComplete && Boolean(onApplyDiscount || discount));
	const discountAt = $derived(checkoutDiscountRowIndex(displaySummary));
	const rowsBefore = $derived(displaySummary.slice(0, discountAt));
	const rowsAfter = $derived(displaySummary.slice(discountAt));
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
		focusable="false"><path d="M3.75 8.25l2.75 2.75 5.75-6" pathLength="1" /></svg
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

{#snippet coinIcon()}<svg
		viewBox="0 0 16 16"
		width="16"
		height="16"
		fill="none"
		stroke="currentColor"
		stroke-width="1.5"
		stroke-linecap="round"
		aria-hidden="true"
		focusable="false"
		><circle cx="8" cy="8" r="6.25" /><path
			d="M9.75 6.1c-.3-.5-.95-.85-1.75-.85-1 0-1.75.55-1.75 1.3 0 1.7 3.5.9 3.5 2.75 0 .75-.75 1.4-1.75 1.4-.85 0-1.5-.4-1.8-.95M8 4.25v1M8 10.75v1"
		/></svg
	>{/snippet}

{#snippet providerMark(provider: NonNullable<CheckoutPaymentMethod["provider"]>)}
	<span class="senly-checkout__provider" data-provider={provider.id} data-method-icon={provider.methodIcon}>
		<span class="senly-checkout__provider-copy">
			<span>{provider.title}</span>
			<span>{provider.description}</span>
		</span>
		{#if provider.cards}
			<span class="senly-checkout__cards" role="img" aria-label="Visa and Mastercard"></span>
		{/if}
	</span>
{/snippet}

{#snippet networkOption(option: CheckoutNetwork)}<span class="senly-checkout__network-label"
		>{option.label}</span
	>{/snippet}

{#snippet field(key: keyof CheckoutFieldErrors, label: RenderableNode, input: FieldInput)}
	{const inputId = $derived(`${id}-${key}`)}
	{const errorId = $derived(`${inputId}-error`)}
	{const message = $derived(errors[key])}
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
			disabled={locked || stablecoinLocked}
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
			><dt><RenderNode node={item.label} /></dt><dd><Money value={item.value} format={displayFormat} {locales} {nonce} /></dd></div
		>{/each}
{/snippet}

<section class={cn("senly-checkout", className)} data-status={alreadyComplete ? "complete" : flow.status} aria-labelledby={titleId}>
	<div class="senly-checkout__layout">
		<div class="senly-checkout__order"
			>{#if onBack || merchant}<header class="senly-checkout__merchant"
				>{#if onBack}<button
						type="button"
						class="senly-checkout__back"
						aria-label={backLabel}
						onclick={onBack}>{@render backIcon()}</button
					>{/if}{#if merchant?.logo}<span class="senly-checkout__logo"
						><RenderNode node={merchant.logo} /></span
					>{/if}{#if merchant}<span class="senly-checkout__merchant-name" title={merchant.name}
						>{merchant.name}</span
					>{/if}</header
			>{/if}<div
				class="senly-checkout__summary"
				data-thumbs={displayItems.some((item) => "image" in item && item.image) ? "" : undefined}
				><div class="senly-checkout__headline" aria-busy={orderView.status === "loading" ? true : undefined}
					><h2 id={titleId} class="senly-checkout__title"
						>{#if orderView.status === "loading" && !product}<span class="senly-checkout__sr-only"
								>{CHECKOUT_DEFAULTS.orderTitle}</span
							><span class="senly-checkout__skeleton senly-checkout__skeleton--title" aria-hidden="true"
							></span>{:else if subscription && !alreadyComplete}Subscribe to <RenderNode node={orderTitle} />{:else}<RenderNode
								node={orderTitle}
							/>{/if}</h2
					>{#if orderView.status === "loading"}<p class="senly-checkout__sr-only" role="status"
							>{CHECKOUT_DEFAULTS.totalsLoadingMessage}</p
						><span class="senly-checkout__skeleton senly-checkout__skeleton--price" aria-hidden="true"
						></span>{:else if !alreadyComplete && orderView.status === "failed"}<p class="senly-checkout__description" role="status"
							>{CHECKOUT_DEFAULTS.totalsUnavailableMessage}</p
						>{:else if !alreadyComplete}<p class="senly-checkout__price"
							><span class="senly-checkout__price-value"
								><Money value={displayPrice} format={displayFormat} {locales} {nonce} /></span
							>{#if priceNote}<span class="senly-checkout__price-note"
									><RenderNode node={priceNote} /></span
								>{/if}</p
						>{/if}{#if product?.description}<p class="senly-checkout__description"
							><RenderNode node={product.description} /></p
						>{/if}</div
				>{#if displayItems.length > 0}<ul class="senly-checkout__items"
						>{#each displayItems as item, index (index)}<li class="senly-checkout__item"
								>{#if "image" in item && item.image}<span class="senly-checkout__thumb"
										><RenderNode node={item.image} /></span
									>{/if}<div class="senly-checkout__item-body"
									><span class="senly-checkout__item-name"
										><RenderNode node={item.name} /></span
									>{#if ("description" in item && item.description) || item.quantity}<span class="senly-checkout__item-meta"
											><RenderNode node={"description" in item ? item.description : undefined} />{#if "description" in item && item.description && item.quantity}{" · "}{/if}{#if item.quantity}{fill(
													CHECKOUT_DEFAULTS.quantityLabel,
													{ quantity: item.quantity },
												)}{/if}</span
										>{/if}</div
								><span class="senly-checkout__item-amount"
									><Money value={item.amount} format={displayFormat} {locales} {nonce} /></span
								></li
							>{/each}</ul
					>{/if}{#if orderView.status === "loading"}<div class="senly-checkout__totals" aria-hidden="true"
						><div class="senly-checkout__rows"
							>{#each [0, 1] as row (row)}<div
									class="senly-checkout__row"
									data-skeleton=""
									data-emphasis={row === 1 ? "" : undefined}
									><span class="senly-checkout__skeleton senly-checkout__skeleton--row-label"
									></span><span class="senly-checkout__skeleton senly-checkout__skeleton--amount"
									></span></div
								>{/each}</div
						></div
					>{:else if displaySummary.length > 0 || hasDiscount}<div class="senly-checkout__totals"
						>{#if rowsBefore.length > 0}<dl class="senly-checkout__rows"
								>{@render summaryRow(rowsBefore)}</dl
							>{/if}{#if hasDiscount}<div
								bind:this={discountBlock}
								class="senly-checkout__discount"
								data-locked={locked ? "" : undefined}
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
										inert={!showAddDiscount || locked}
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
										inert={!revealOpen || locked}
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
												><div class="senly-checkout__discount-code" inert={locked}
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
													>{#if visibleDiscount?.amount !== undefined && fromProps}<Money
															value={visibleDiscount.amount}
															format={displayFormat}
															{locales}
															{nonce}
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
									>{/if}{#if notice.action && isSafeHref(notice.action.href)}<a
										class="senly-checkout__link"
										href={notice.action.href}><RenderNode node={notice.action.label} /></a
									>{:else if notice.action}<span class="senly-checkout__notice-text"
										><RenderNode node={notice.action.label} /></span
									>{/if}</div
							></div
						>{/if}<fieldset class="senly-checkout__section"
						><legend class="senly-checkout__heading"><RenderNode node={contactHeading} /></legend
						>{#if prefill}<span class="senly-checkout__notice-text">{prefill.contact}</span>{:else}{@render field("email", emailLabel, {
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
						})}{/if}</fieldset
					><fieldset class="senly-checkout__section"
						><legend class="senly-checkout__heading"><RenderNode node={paymentHeading} /></legend
						>{#if optionsLoading}<div class="senly-checkout__methods" aria-busy="true"
								><p class="senly-checkout__sr-only" role="status"
									>{CHECKOUT_DEFAULTS.paymentMethodsLoadingMessage}</p
								>{#each [0, 1] as row (row)}<div
										class="senly-checkout__method"
										data-skeleton=""
										aria-hidden="true"
										><span class="senly-checkout__method-header"
											><span class="senly-checkout__skeleton senly-checkout__skeleton--radio"
											></span><span
												class="senly-checkout__skeleton senly-checkout__skeleton--label"
											></span></span
										></div
									>{/each}</div
							>{:else if optionsUnavailable}<div class="senly-checkout__notice" role="status"
								>{@render infoIcon()}<div class="senly-checkout__notice-body"
									><p class="senly-checkout__notice-title"
										>{CHECKOUT_DEFAULTS.paymentUnavailableMessage}</p
									></div
								></div
							>{:else if methods.length > 0 && methods.every((method) => method.provider)}
								<RadioGroup
									class="senly-checkout__methods"
									aria-label={CHECKOUT_DEFAULTS.paymentHeading}
									value={switchingTo ?? selectedMethod.id}
									disabled={locked || switchingTo !== null}
									onValueChange={(value) => {
										const method = methods.find((item) => item.id === value);
										if (method) chooseMethod(method);
									}}
								>
									{#each methods as method (method.id)}
										<label
											class="senly-checkout__method senly-checkout__method-header"
											data-selected={method.id === (switchingTo ?? selectedMethod.id) ? "" : undefined}
										>
											<RadioGroupItem value={method.id} />
											{#if method.provider}{@render providerMark(method.provider)}{/if}
										</label>
									{/each}
								</RadioGroup>
							{:else}<div class="senly-checkout__methods"
								>{#each methods as method (method.id)}{const selected = $derived(method.id === (switchingTo ?? selectedMethod.id))}{const open = $derived(selected &&
										switchingTo === null &&
										method.id === selectedMethod.id)}{const icon = $derived(method.icon ??
										(method.kind === "mobile-money" || method.kind === "saved"
											? phoneIcon
											: method.kind === "stablecoin"
												? coinIcon
												: null))}{const logos = $derived(selected && selectedNetwork?.logo
											? [selectedNetwork]
											: (method.networks?.filter((option) => option.logo) ?? []))}<div
										class="senly-checkout__method"
										data-selected={selected ? "" : undefined}
										aria-busy={switchingTo === method.id || undefined}
										><label class="senly-checkout__method-header"
											><input
												type="radio"
												class="senly-checkout__method-radio"
												name={`${id}-method`}
												value={method.id}
												checked={selected}
												disabled={locked || stablecoinLocked || switchingTo !== null}
												onchange={() => chooseMethod(method)}
											/>{#if icon}<span class="senly-checkout__method-icon"
													><RenderNode node={icon} /></span
												>{/if}{#if method.provider}
												{@render providerMark(method.provider)}
											{:else}
												<span class="senly-checkout__method-label"><RenderNode node={method.label} /></span>
											{/if}{#if method.detail}<span class="senly-checkout__method-detail"
													>{method.detail}</span
												>{/if}{#if switchingTo === method.id}<span
													class="senly-checkout__spinner"
													aria-hidden="true"
												></span>{:else if method.kind === "stablecoin" && assetLogos.length > 0}<span
													class="senly-checkout__method-logos"
													aria-hidden="true"
													>{#each assetLogos as entry (entry.symbol)}<span
															class="senly-checkout__method-logo"
															><LogoMark logo={entry.logo} size={18} /></span
														>{/each}</span
												>{:else if method.kind !== "stablecoin" && logos.length > 0}<span
													class="senly-checkout__method-logos"
													aria-hidden="true"
													>{#each logos as option (option.id)}<span class="senly-checkout__method-logo"
															><RenderNode node={option.logo} /></span
														>{/each}</span
												>{/if}</label
										>{#if method.kind === "saved" || method.kind === "hosted" || method.kind === "free"}{:else if method.kind === "stablecoin"}{#if client}<MethodCollapse {open}
													><div class="senly-checkout__method-body"
														><StablecoinPayment
															{client}
															{wallets}
															{checkWalletBalance}
															{fundingLinks}
															customer={{ email, firstName, lastName }}
															{validateContact}
															onLockChange={(next) => (stablecoinLocked = next)}
															onPaid={(paid) => {
																stablecoinReceipt = paid;
																flowActor.send({ type: "HOST_SUCCEEDED" });
															}}
														/></div
													></MethodCollapse
												>{/if}{:else}<MethodCollapse {open}
												><div class="senly-checkout__method-body"
													>{#if selectedNetwork && networks.length > 1}<div class="senly-checkout__field"
															><label
																id={networkLabelId}
																for={networkTriggerId}
																class="senly-checkout__label"
																><RenderNode node={networkLabel} /></label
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
																	class="senly-checkout__select"
																	><SelectValue class="senly-checkout__select-value"
																		>{#snippet children(value)}{const option = $derived(networks.find(
																				(item) => item.id === value,
																			))}{#if option}{@render networkOption(option)}{/if}{/snippet}</SelectValue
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
												></MethodCollapse
											>{/if}</div
									>{/each}</div
							>{/if}{#if switchFailed}<p class="senly-checkout__field-error" role="alert"
								>{currencySwitchErrorMessage}</p
							>{/if}{#if allowBusiness}<label class="senly-checkout__check"
								><input type="checkbox" bind:checked={business} disabled={locked} /><span
									><RenderNode node={businessLabel} /></span
								></label
							>{/if}</fieldset
					>{#if !(stablecoinSelected || optionsLoading || optionsUnavailable)}<div
							class="senly-checkout__submit"
						><button
							type="submit"
							class="senly-checkout__pay"
							data-phase={phase}
							aria-disabled={locked ? true : undefined}
							aria-describedby={statusId}
							><span
								class="senly-checkout__pay-label"
								data-pay-label="idle"
								data-handoff={!payLabel && !subscription && selectedMethod.provider ? "" : undefined}
								aria-hidden={phase !== "idle"}><RenderNode node={payText} /></span
							><span
								class="senly-checkout__pay-label"
								data-pay-label="pending"
								aria-hidden={phase !== "pending"}><RenderNode node={pendingLabel} /></span
							><span class="senly-checkout__sr-only" aria-hidden={phase !== "paid"}
								><RenderNode node={noPaymentRequired ? CHECKOUT_DEFAULTS.checkoutCompleteTitle : paidLabel} /></span
							><span class="senly-checkout__pay-icon" aria-hidden="true"
								><span class="senly-checkout__pay-icon-scale">{@render payIcon()}</span></span
							></button
						><p id={statusId} class="senly-checkout__sr-only" role="status" aria-live="polite"
							>{#if processing}<RenderNode node={approveText} />{#if promptHint}{` ${promptHint}`}{/if}{:else if succeeded}<RenderNode
									node={successText}
								/>{/if}</p
						><p
							class="senly-checkout__sr-only"
							role="alert"
							>{#if showFailure}<RenderNode node={failureText} />{/if}</p
						><div class="senly-checkout__collapse" data-open={showFailure ? "" : undefined} inert={!showFailure}
							><div class="senly-checkout__collapse-inner"
								><p class="senly-checkout__failed"
									><span aria-hidden="true"
										><RenderNode node={showFailure ? failureText : shownFailure} /></span
									>{#if onRetry || client}<button type="button" class="senly-checkout__retry" onclick={retry}
											><RenderNode node={retryText} /></button
										>{/if}</p
								></div
							></div
						><div
							class="senly-checkout__message"
							data-state={processing ? "approve" : "terms"}
							><div class="senly-checkout__approve" aria-hidden="true" inert={!processing}
								><p><RenderNode node={approveText} /></p
								>{#if promptHint}<p class="senly-checkout__approve-hint">{promptHint}</p>{/if}{#if promptTimeText}<p
										class="senly-checkout__pill senly-checkout__approve-time"
									>{promptTimeText}</p
								>{/if}</div
							>{#if termsText}<p
									class="senly-checkout__terms"
									aria-hidden={processing ? true : undefined}
									inert={processing}><RenderNode node={termsText} /></p
								>{/if}</div
						></div
					>{/if}</form
				>{#if receipt || receiptMounted}<div
						class="senly-checkout__success"
						aria-hidden={receipt ? undefined : true}
						data-hidden={receipt ? undefined : ""}
						data-tinted={stablecoinReceipt?.tint ? "" : undefined}
						style:--senly-stablecoin-tint={stablecoinReceipt?.tint ?? undefined}
						inert={!receipt}
						><span class="senly-checkout__badge" aria-hidden="true">{@render checkIcon()}</span
						><div class="senly-checkout__success-head"
							><h3
								bind:this={successTitleElement}
								class="senly-checkout__success-title"
								tabindex="-1"><RenderNode node={successText} /></h3
							>{#if !alreadyComplete && successDescription}<p class="senly-checkout__success-description"
									><RenderNode node={successDescription} /></p
								>{/if}</div
						>{#if !alreadyComplete && !noPaymentRequired}<dl class="senly-checkout__details"
								><div class="senly-checkout__detail"
									><dt><RenderNode node={amountPaidLabel} /></dt><dd
										><Money value={displayTotal} format={displayFormat} {locales} {nonce} /></dd
									></div
								><div class="senly-checkout__detail"
									><dt>{CHECKOUT_DEFAULTS.paidWithLabel}</dt><dd
										><RenderNode
											node={paymentMethodLabel ??
												stablecoinReceipt?.paidWith ??
												paidWith ??
												clientOptions?.pending?.label ??
												selectedMethod.label}
										/></dd
									></div
								>{#if reference || clientReference || stablecoinReceipt?.reference}<div
										class="senly-checkout__detail"
										><dt>{CHECKOUT_DEFAULTS.referenceLabel}</dt><dd
											class="senly-checkout__mono"
											translate="no"
											><RenderNode
												node={reference ?? clientReference ?? stablecoinReceipt?.reference ?? undefined}
											/></dd
										></div
									>{/if}</dl
							>{/if}{#if stablecoinReceipt?.explorerHref}<a
								class="senly-checkout__success-link"
								href={stablecoinReceipt.explorerHref}
								target="_blank"
								rel="noopener noreferrer">{stablecoinReceipt.explorerLabel}</a
							>{/if}<button type="button" class="senly-checkout__continue" onclick={onContinue}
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

<script lang="ts" module>
	import type { WalletFlowStep } from "@senly/billing-core";

	const STEP_EXIT_MS = 220;
	const APP_LINK_FALLBACK_MS = 1500;
	const HEIGHT_SETTLE_MS = 320;

	const PROGRESS_STEPS: Partial<Record<WalletFlowStep, true>> = {
		submitted: true,
		detected: true,
		confirming: true,
	};

	const LOCKED_STEPS: Partial<Record<WalletFlowStep, true>> = {
		reserving: true,
		awaiting_signature: true,
		submitted: true,
		detected: true,
		confirming: true,
		succeeded: true,
		under_review: true,
	};

	const LOADING_STEPS: Partial<Record<WalletFlowStep, true>> = {
		loading_options: true,
		resuming: true,
		reserving: true,
		discovering: true,
	};

	export type StablecoinReceipt = {
		paidWith: string;
		reference: string | null;
		explorerHref: string | null;
		explorerLabel: string | null;
		tint: string | null;
	};

	function shortId(value: string): string {
		const { start, end } = splitAddress(value);
		return value.length > start.length + end.length ? `${start}…${end}` : value;
	}

	function idempotencyKey(): string {
		return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
	}

	function fiatAmount(tokenAmount: string): string {
		const [whole, fraction = ""] = tokenAmount.split(".");
		return `${whole}.${fraction.padEnd(2, "0").slice(0, 2)}`;
	}
</script>

<script lang="ts">
	import {
		CHECKOUT_DEFAULTS,
		type CheckoutClient,
		type CheckoutPayInput,
		disconnectWalletFlow,
		explorerTxUrl,
		fill,
		formatCountdown,
		formatTokenAmount,
		type IconRect,
		isOpenableHref,
		readEnvironment,
		splitAddress,
		STABLECOIN_CHECKOUT_DEFAULTS as C,
		stablecoinSendFeeNote,
		type StablecoinFamilyClient,
		type StablecoinFundingLinks,
		stablecoinAssetColor,
		stablecoinAssetLogo,
		createWalletBalanceMonitor,
		type WalletBalanceReading,
		walletCountdownMs,
		watchWalletCountdown,
		walletPaymentReview,
		stablecoinNetworkColor,
		stablecoinNetworkLogo,
		WALLETCONNECT_LOGO,
		type WalletFlowEvent,
		type WalletFlowNote,
		type WalletInfo,
		walletFlowMachine,
		walletFlowState,
		walletFlowStep,
		walletReservationPhase,
		walletsSharingName,
	} from "@senly/billing-core";
	import { Alert, AlertDescription, AlertTitle } from "@senly/ui/svelte/alert";
	import { buttonVariants } from "@senly/ui/svelte/button";
	import { onDestroy, onMount, untrack } from "svelte";

	import { useMachineActor } from "../../../internal/machine-actor.svelte.js";
	import AddressText from "./AddressText.svelte";
	import AmountCard from "./AmountCard.svelte";
	import AssetChoice from "./AssetChoice.svelte";
	import { useClientSnapshot } from "./client-snapshot.svelte.js";
	import ConnectingRing from "./ConnectingRing.svelte";
	import CopyButton from "./CopyButton.svelte";
	import LogoMark from "./LogoMark.svelte";
	import Note from "./Note.svelte";
	import ProgressTrack from "./ProgressTrack.svelte";
	import QrCode from "./QrCode.svelte";
	import SendStep from "./SendStep.svelte";
	import StepHeader from "./StepHeader.svelte";
	import WalletRow from "./WalletRow.svelte";

	type Props = {
		client: CheckoutClient;
		wallets: readonly StablecoinFamilyClient[];
		checkWalletBalance: boolean;
		fundingLinks?: StablecoinFundingLinks;
		customer: CheckoutPayInput["customer"];
		validateContact: () => CheckoutPayInput["customer"] | null;
		onLockChange: (locked: boolean) => void;
		onPaid: (receipt: StablecoinReceipt | null) => void;
	};

	let {
		client,
		wallets,
		checkWalletBalance,
		fundingLinks,
		customer,
		validateContact,
		onLockChange,
		onPaid,
	}: Props = $props();

	const TRACK_LABELS = {
		sent: C.sentStopLabel,
		seen: C.seenStopLabel,
		final: C.finalStopLabel,
	};

	const id = $props.id();
	const clientSnapshot = useClientSnapshot(() => client);
	const environment = readEnvironment(
		window.matchMedia ? (query) => window.matchMedia(query) : undefined,
	);
	const flow = useMachineActor(
		walletFlowMachine,
		untrack(() => {
			const option = client
				.getSnapshot()
				.options.value.find((entry) => entry.type === "stablecoin");
			return {
				transport: client.transport,
				networks: option?.networks ?? [],
				families: wallets,
				handheld: environment.handheld,
				createIdempotencyKey: idempotencyKey,
				customer,
			};
		}),
	);
	const snapshot = $derived(flow.snapshot);

	let buyerActed = false;
	let buyerStarted = false;
	let resumed = false;
	let direction: "forward" | "back" = "forward";
	let chosenIcon = $state.raw<IconRect | null>(null);

	function buyer(event: WalletFlowEvent) {
		buyerStarted = true;
		buyerActed = true;
		direction = event.type === "BACK" || event.type === "CHANGE_ASSET" ? "back" : "forward";
		flow.send(event);
		window.setTimeout(() => {
			buyerActed = false;
		}, 0);
	}

	let stopPoll: (() => void) | undefined;
	onMount(() => {
		stopPoll = client.pollAttempt();
		return () => {
			stopPoll?.();
			disconnectWalletFlow(flow.snapshot).catch(() => undefined);
		};
	});

	const polledAttempt = $derived(
		clientSnapshot.current?.attempt?.type === "stablecoin" ? clientSnapshot.current.attempt : null,
	);
	$effect(() => {
		const view = polledAttempt;
		if (!view) return;
		untrack(() => {
			const state = walletFlowState(flow.snapshot);
			if (
				!resumed &&
				!buyerStarted &&
				(state === "choosing_asset" || state === "loading_options")
			) {
				resumed = true;
				flow.send({ type: "RESUME" });
				return;
			}
			flow.send({ type: "ATTEMPT_VIEW", view });
		});
	});

	const step = $derived(walletFlowStep(snapshot));
	const panel = $derived(step === "reserving" ? "choosing_asset" : step);
	const context = $derived(snapshot.context);
	const sharedNames = $derived(walletsSharingName(context.wallets));
	const attempt = $derived(context.attempt);
	const network = $derived(context.network);
	const wallet = $derived(context.wallet);
	const pairing = $derived(context.pairing);
	const handheld = $derived(context.handheld);
	const asset = $derived(context.asset?.symbol ?? attempt?.asset ?? "");
	const amount = $derived(attempt ? formatTokenAmount(attempt.remaining, attempt.decimals) : "");
	const walletName = $derived(wallet?.name ?? "");
	const networkName = $derived(network?.name ?? "");
	const stepCopy = $derived({ ...C.walletStepCopy, ...context.client?.copy });
	const walletConnecting = $derived(wallet?.via === "walletconnect");
	const delayed = $derived(attempt?.networkDelayed === true);

	let now = $state(Date.now());
	const deadline = $derived(context.attemptDeadline);
	$effect(() =>
		watchWalletCountdown(step, deadline, (value) => {
			now = value;
		}),
	);
	const remainingMs = $derived(walletCountdownMs(context, now));
	const reservedTime = $derived(remainingMs === null ? null : formatCountdown(remainingMs));
	let reading = $state.raw<WalletBalanceReading | null>(null);
	const monitor = createWalletBalanceMonitor((value) => {
		reading = value;
	});
	const enabled = $derived(checkWalletBalance && remainingMs !== null && remainingMs > 0);
	$effect(() => {
		const active = enabled;
		const current = step;
		const snapshotContext = context;
		untrack(() => monitor.update(active, current, snapshotContext));
	});
	onDestroy(monitor.stop);
	const review = $derived(
		walletPaymentReview(step, context, fundingLinks, enabled ? reading : null, remainingMs),
	);
	const warning = $derived(review.warning);

	let fallbackShown = $state(false);
	let fallbackTimer: number | undefined;
	onMount(() => {
		const cancel = () => {
			if (document.visibilityState === "hidden") window.clearTimeout(fallbackTimer);
		};
		document.addEventListener("visibilitychange", cancel);
		window.addEventListener("pagehide", cancel);
		return () => {
			window.clearTimeout(fallbackTimer);
			document.removeEventListener("visibilitychange", cancel);
			window.removeEventListener("pagehide", cancel);
		};
	});
	function resetFallback() {
		window.clearTimeout(fallbackTimer);
		fallbackShown = false;
	}
	function opened(href: string) {
		resetFallback();
		if (/^https?:/i.test(href)) return;
		fallbackTimer = window.setTimeout(() => {
			if (document.visibilityState === "visible") fallbackShown = true;
		}, APP_LINK_FALLBACK_MS);
	}

	$effect(() => {
		const locked = LOCKED_STEPS[step] === true;
		untrack(() => onLockChange(locked));
	});
	onDestroy(() => onLockChange(false));
	$effect(() => {
		void step;
		untrack(resetFallback);
	});

	const payTitle = $derived(fill(C.payTitle, { amount, asset }));
	const title = $derived.by((): string => {
		switch (step) {
			case "loading_options":
			case "options_unavailable":
			case "resuming":
			case "choosing_asset":
			case "reserving":
				return C.chooseAssetTitle;
			case "choosing_method":
				return payTitle;
			case "discovering":
				return handheld ? payTitle : C.connectWalletTitle;
			case "choosing_wallet":
				return C.connectWalletTitle;
			case "phone_list":
				return payTitle;
			case "no_wallet":
				return C.noWalletTitle;
			case "connecting":
				return walletConnecting && pairing
					? handheld
						? C.connectWalletTitle
						: C.connectPhoneWalletTitle
					: C.connectingTitle;
			case "switching_network":
				return fill(C.switchNetworkTitle, { network: networkName });
			case "ready":
				return C.reviewTitle;
			case "awaiting_signature":
				return fill(C.approveTitle, { wallet: walletName });
			case "submitted":
				return (attempt?.txId ?? context.txId ?? null) === null
					? fill(C.sentUnknownTitle, { network: networkName })
					: C.sentTitle;
			case "showing_instructions":
				return fill(C.sendTitle, { amount, asset });
			case "detected":
				return C.transferSeenTitle;
			case "confirming":
				return C.confirmingTitle;
			case "succeeded":
				return attempt ? C.paidTitle : CHECKOUT_DEFAULTS.noPaymentRequiredTitle;
			case "failed":
				return C.failedTitle;
			case "expired":
				return C.expiredTitle;
			case "under_review":
				return C.underReviewTitle;
		}
	});

	let heading = $state<HTMLHeadingElement>();
	let stepElement = $state<HTMLDivElement>();
	let focusInside = false;
	let firstView = true;
	let announcement = $state("");
	const viewKey = $derived(`${panel}:${title}`);
	$effect(() => {
		void viewKey;
		untrack(() => {
			if (firstView) {
				firstView = false;
				return;
			}
			announcement = title;
			const active = document.activeElement;
			const lost = focusInside && (active === null || active === document.body);
			if (buyerActed || lost) heading?.focus();
		});
	});
	$effect(() => {
		void snapshot;
		void clientSnapshot.current;
		untrack(() => {
			const active = document.activeElement;
			if ((buyerActed || focusInside) && (active === null || active === document.body))
				heading?.focus();
		});
	});

	let height = $state<number | null>(null);
	let animating = $state(false);
	onMount(() => {
		const element = stepElement;
		if (!element || typeof ResizeObserver === "undefined") return;
		let last = element.offsetHeight;
		let timer: number | undefined;
		height = last;
		const observer = new ResizeObserver(() => {
			const next = element.offsetHeight;
			if (next === last) return;
			last = next;
			height = next;
			animating = true;
			window.clearTimeout(timer);
			timer = window.setTimeout(() => (animating = false), HEIGHT_SETTLE_MS);
		});
		observer.observe(element);
		return () => {
			observer.disconnect();
			window.clearTimeout(timer);
		};
	});

	const bodyKey = $derived(PROGRESS_STEPS[panel] ? "progress" : panel);
	let bodyElement = $state<HTMLDivElement>();
	let lastBody: { element: HTMLDivElement; key: string; node: HTMLElement; top: number } | null = null;

	$effect(() => {
		const element = bodyElement;
		void snapshot;
		void clientSnapshot.current;
		void now;
		void fallbackShown;
		void announcement;
		void height;
		void animating;
		untrack(() => {
			const container = stepElement;
			if (!element || !container) return;
			const previous = lastBody;
			const changed = previous?.element !== element;
			const key = changed ? bodyKey : previous.key;
			if (previous && changed) {
				const way = direction;
				element.dataset.enter = way;
				const ghost = previous.node;
				ghost.classList.add("senly-checkout__stablecoin-body--leaving");
				ghost.dataset.leave = way;
				if (previous.key === "connecting" && (key === "ready" || key === "switching_network"))
					ghost.dataset.connected = "";
				ghost.setAttribute("aria-hidden", "true");
				ghost.inert = true;
				ghost.style.top = `${previous.top}px`;
				for (const node of ghost.querySelectorAll("[id], [role]")) {
					node.removeAttribute("id");
					node.removeAttribute("role");
				}
				container.appendChild(ghost);
				window.setTimeout(() => ghost.remove(), STEP_EXIT_MS);
			}
			if (changed) direction = "forward";
			lastBody = {
				element,
				key,
				// SAFETY: cloneNode(true) on an HTMLElement returns an HTMLElement.
				node: element.cloneNode(true) as HTMLElement,
				top: element.offsetTop,
			};
		});
	});

	const backEvent = $derived<WalletFlowEvent | null>(
		step !== "ready" && step !== "switching_network" && snapshot.can({ type: "BACK" })
			? { type: "BACK" }
			: null,
	);
	const backLabel = $derived(step === "choosing_method" ? C.changeNetworkLabel : C.backLabel);
	const tint = $derived(
		network ? stablecoinNetworkColor(network.id) : asset ? stablecoinAssetColor(asset) : null,
	);

	function receipt(): StablecoinReceipt | null {
		if (!attempt) return null;
		const paidTxId = attempt.txId ?? context.txId ?? null;
		return {
			paidWith: networkName ? fill(C.paidWithTemplate, { asset, network: networkName }) : asset,
			reference: paidTxId ? shortId(paidTxId) : null,
			explorerHref:
				network && paidTxId ? explorerTxUrl(network.explorerTxUrl, paidTxId) : null,
			explorerLabel: network ? fill(C.viewOnExplorerLabel, { explorer: network.explorerName }) : null,
			tint,
		};
	}
	$effect(() => {
		if (step !== "succeeded") return;
		untrack(() => {
			stopPoll?.();
			stopPoll = undefined;
			onPaid(receipt());
		});
	});

	function noteText(note: WalletFlowNote): string | null {
		switch (note) {
			case "reserve_failed":
				return C.reserveFailedNote;
			case "connection_declined":
				return C.connectionDeclinedNote;
			case "connection_failed":
				return C.connectionFailedNote;
			case "switch_unavailable":
				return fill(stepCopy.switchUnavailableBody, {
					wallet: walletName,
					network: networkName,
				});
			case "transfer_declined":
				return C.transferDeclinedNote;
			case "send_failed":
				return stepCopy.sendFailedBody;
			case "insufficient_fee_funds":
				return fill(stepCopy.feeFundsBody, {
					fee_asset: network?.feeAsset ?? "",
					network: networkName,
				});
			case "insufficient_funds":
				return fill(C.fundsNote, { asset, network: networkName });
			default:
				return null;
		}
	}
	const noteMessage = $derived(noteText(context.note));
	const shownNote = $derived(noteMessage && step !== "switching_network" ? noteMessage : null);
	const networkLogo = $derived(network ? stablecoinNetworkLogo(network.id) : null);
	const assetLogo = $derived(stablecoinAssetLogo(asset));

	function chooseWallet(entry: WalletInfo, rect: IconRect | null) {
		chosenIcon = rect;
		buyer({ type: "CHOOSE_WALLET", walletId: entry.id });
	}
</script>

{#snippet statusIcon(tone: "success" | "error" | "neutral")}<svg
		viewBox="0 0 20 20"
		width="20"
		height="20"
		fill="none"
		stroke="currentColor"
		stroke-width="1.5"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
		focusable="false"
		><circle cx="10" cy="10" r="8.25" />{#if tone === "success"}<path
				d="M6.5 10.25l2.5 2.5 4.5-5"
			/>{:else if tone === "error"}<path d="M7.5 7.5l5 5M12.5 7.5l-5 5" />{:else}<path
				d="M10 5.75V10l2.75 1.75"
			/>{/if}</svg
	>{/snippet}

{#snippet status(tone: "success" | "error" | "neutral", text: string)}<div
		class="senly-checkout__stablecoin-status"
		data-tone={tone}
		><span class="senly-checkout__stablecoin-status-icon">{@render statusIcon(tone)}</span><p
			class="senly-checkout__stablecoin-status-body">{text}</p
		></div
	>{/snippet}

{#snippet spinner()}<div class="senly-checkout__stablecoin-status"
		><span class="senly-checkout__stablecoin-spinner" aria-hidden="true"></span></div
	>{/snippet}

{#snippet shortfall(warning: NonNullable<typeof review.warning>)}
	<Alert variant="warning" data-surface="subtle" class="senly-checkout__shortfall">
		<svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M7.13 2.5a1 1 0 0 1 1.74 0l5.5 9.5a1 1 0 0 1-.87 1.5H2.5a1 1 0 0 1-.87-1.5zM8 6.25v3M8 11.25h.01" /></svg>
		<AlertTitle>{warning.title}</AlertTitle>
		<AlertDescription>
			<span>{warning.body}</span>
			{#if warning.link}
				<div class="senly-checkout__funding-action">
					<a class={buttonVariants({variant:"outline",size:"sm", class:"senly-checkout__funding-link"})}
						href={warning.link.href} target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer"
						aria-label={fill(C.fundingLinkLabel,{host:warning.link.hostname})}>
						{C.fundingAction}
						<svg width="16" height="16" aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12 12 4M5 4h7v7"/></svg>
					</a>
					<bdi translate="no">{warning.link.hostname}</bdi>
				</div>
			{/if}
		</AlertDescription>
	</Alert>
{/snippet}
{#snippet errorNote()}{#if shownNote}<Note tone="error" text={shownNote} />{/if}{/snippet}

{#snippet delayedNote()}{#if delayed}<Note
			tone="warning"
			text={fill(C.networkDelayedNote, { network: networkName })}
		/>{/if}{/snippet}

{#snippet fallbackNote()}{#if fallbackShown}<Note tone="info" text={C.linkFallbackNote} />{/if}{/snippet}

{#snippet amountCard()}{#if attempt}<AmountCard
			{amount}
			{asset}
			{assetLogo}
			fiat={fill(C.fiatAmount, {
				currency: "USD",
				amount: fiatAmount(amount),
			})}
			countdown={reservedTime}
			countdownLabel={fill(C.reservedFor, { time: reservedTime ?? "" })}
			paused={delayed}
		/>{/if}{/snippet}

{#snippet sendNotes()}{@render delayedNote()}{@render errorNote()}{/snippet}

{#snippet walletRow(entry: WalletInfo, phone: boolean)}{#if entry.via === "walletconnect"}<WalletRow
			name={phone ? C.anotherWalletLabel : C.otherWalletsLabel}
			detail={C.walletConnectLabel}
			accessibleName={phone ? C.anotherWalletName : C.otherWalletsLabel}
			icon={null}
			logo={WALLETCONNECT_LOGO}
			onSelect={(rect) => chooseWallet(entry, rect)}
		/>{:else}{const shared = $derived(sharedNames.has(entry.id))}{const accessibleName = $derived(fill(
			entry.via === "injected" ? C.installedWalletName : C.phoneWalletName,
			{ wallet: entry.name },
		))}<WalletRow
			name={entry.name}
			detail={shared
				? C.sharedNameLabel
				: entry.via === "injected"
					? C.installedLabel
					: C.onThisPhoneLabel}
			detailWarning={shared}
			accessibleName={shared
				? fill(C.sharedNameWalletName, { wallet: accessibleName })
				: accessibleName}
			icon={entry.icon}
			onSelect={(rect) => chooseWallet(entry, rect)}
		/>{/if}{/snippet}

{#snippet account()}{#if context.session}<div class="senly-checkout__stablecoin-account"
			><span
				class="senly-checkout__stablecoin-account-address"
				title={context.session.account}
				translate="no">{shortId(context.session.account)}</span
			><button
				type="button"
				class="senly-checkout__stablecoin-link"
				onclick={() => buyer({ type: "CHANGE_ASSET" })}>{C.disconnectLabel}</button
			></div
		>{/if}{/snippet}

<div
	class="senly-checkout__stablecoin"
	data-step={step}
	data-animating={animating ? "" : undefined}
	aria-busy={LOADING_STEPS[step] || undefined}
	style:--senly-stablecoin-tint={tint ?? undefined}
	style:height={height === null ? undefined : height === 0 ? "0" : `${height}px`}
	onfocusin={() => {
		focusInside = true;
	}}
	onfocusout={(event) => {
		const next = event.relatedTarget;
		if (next instanceof Node && !event.currentTarget.contains(next)) focusInside = false;
	}}
	><div bind:this={stepElement} class="senly-checkout__stablecoin-step"
		><StepHeader
			{title}
			{backLabel}
			bind:heading
			onBack={backEvent ? () => buyer(backEvent) : undefined}
		/>{#key bodyKey}<div bind:this={bodyElement} class="senly-checkout__stablecoin-body"
				>{#if step === "loading_options" || step === "resuming" || step === "discovering" || step === "succeeded"}{@render spinner()}{:else if step === "options_unavailable"}<Note
						tone="error"
						text={CHECKOUT_DEFAULTS.paymentUnavailableMessage}
					/><div class="senly-checkout__stablecoin-actions"
						><button
							type="button"
							class="senly-checkout__stablecoin-secondary"
							onclick={() => buyer({ type: "CHECK_AGAIN" })}>{C.checkAgainLabel}</button
						></div
					>{:else if panel === "choosing_asset"}<AssetChoice
						reservation={walletReservationPhase(snapshot)}
						{id}
						networks={context.networks}
						note={shownNote}
						onContinue={(choice) => {
							const contact = validateContact();
							if (!contact) return;
							buyer({ type: "CHOOSE_ASSET", ...choice, customer: contact });
						}}
					/>{:else if step === "choosing_method"}{@render amountCard()}{@render errorNote()}<div
						class="senly-checkout__stablecoin-actions"
						><button
							type="button"
							class="senly-checkout__stablecoin-primary"
							onclick={() => buyer({ type: "PAY_WITH_WALLET" })}>{C.connectWalletLabel}</button
						><button
							type="button"
							class="senly-checkout__stablecoin-secondary"
							onclick={() => buyer({ type: "PAY_BY_SENDING" })}>{C.payBySendingLabel}</button
						></div
					>{:else if step === "choosing_wallet"}<div class="senly-checkout__stablecoin-list"
						>{#each context.wallets.filter((entry) => entry.via !== "walletconnect") as entry (entry.id)}{@render walletRow(
								entry,
								false,
							)}{/each}{#each context.wallets.filter((entry) => entry.via === "walletconnect") as entry (entry.id)}{@render walletRow(
								entry,
								false,
							)}{/each}</div
					>{@render errorNote()}<div class="senly-checkout__stablecoin-footer"
						><button
							type="button"
							class="senly-checkout__stablecoin-link"
							onclick={() => buyer({ type: "PAY_BY_SENDING" })}>{C.noWalletLinkLabel}</button
						></div
					>{:else if step === "phone_list"}{const links = $derived(typeof window !== "undefined"
							? (context.client?.deepLinks?.({ url: window.location.href }) ?? [])
							: [])}{const uri = $derived(attempt?.paymentUri && network?.paymentUriVerified
							? isOpenableHref(attempt.paymentUri)
								? attempt.paymentUri
								: null
							: null)}{@render amountCard()}<div class="senly-checkout__stablecoin-list"
						>{#each context.wallets.filter((entry) => entry.via !== "walletconnect") as entry (entry.id)}{@render walletRow(
								entry,
								true,
							)}{/each}{#each links.filter( (link) => isOpenableHref(link.href), ) as link (`link-${link.walletId}`)}<WalletRow
								name={fill(C.openInWalletLabel, { wallet: link.name })}
								accessibleName={fill(C.openInWalletName, { wallet: link.name })}
								icon={null}
								href={link.href}
								onSelect={() => opened(link.href)}
							/>{/each}{#if uri}<WalletRow
								name={C.sendFromPhoneWalletLabel}
								accessibleName={C.sendFromPhoneWalletLabel}
								icon={null}
								href={uri}
								onSelect={() => opened(uri)}
							/>{/if}{#each context.wallets.filter((entry) => entry.via === "walletconnect") as entry (entry.id)}{@render walletRow(
								entry,
								true,
							)}{/each}<WalletRow
							name={C.copyAmountAndAddressLabel}
							accessibleName={C.copyAmountAndAddressLabel}
							icon={null}
							onSelect={() => buyer({ type: "PAY_BY_SENDING" })}
						/><WalletRow
							name={C.payFromAnotherDeviceLabel}
							accessibleName={C.payFromAnotherDeviceLabel}
							icon={null}
							onSelect={() => buyer({ type: "SHOW_QR" })}
						/></div
					>{@render fallbackNote()}{@render errorNote()}{:else if step === "no_wallet"}<p
						class="senly-checkout__stablecoin-text">{stepCopy.noWalletBody}</p
					><div class="senly-checkout__stablecoin-actions"
						><button
							type="button"
							class="senly-checkout__stablecoin-primary"
							onclick={() => buyer({ type: "PAY_BY_SENDING" })}>{C.payBySendingLabel}</button
						><button
							type="button"
							class="senly-checkout__stablecoin-secondary"
							onclick={() => buyer({ type: "CHECK_AGAIN" })}>{C.checkAgainLabel}</button
						></div
					>{:else if step === "connecting"}{const copyId = $derived(`${id}-connection-link`)}{#if walletConnecting && pairing && handheld}{const other = $derived(isOpenableHref(pairing.uri) ? pairing.uri : null)}<div
							class="senly-checkout__stablecoin-list"
							>{#each pairing.links.filter((link) => isOpenableHref(link.href)) as link (link.walletId)}<WalletRow
									name={fill(C.openWalletLabel, { wallet: link.name })}
									accessibleName={fill(C.openWalletLabel, { wallet: link.name })}
									icon={null}
									href={link.href}
									onSelect={() => opened(link.href)}
								/>{/each}{#if other}<WalletRow
									name={C.otherWalletLabel}
									accessibleName={C.otherWalletLabel}
									icon={null}
									logo={WALLETCONNECT_LOGO}
									href={other}
									onSelect={() => opened(other)}
								/>{/if}</div
						><CopyButton
							value={pairing.uri}
							label={C.copyConnectionLinkLabel}
							copiedLabel={C.connectionLinkCopiedMessage}
							variant="block"
						/>{@render fallbackNote()}{:else if walletConnecting && pairing}<QrCode
							value={pairing.uri}
							mark={WALLETCONNECT_LOGO}
							label={C.pairingQrName}
							describedBy={copyId}
						/><p class="senly-checkout__stablecoin-text">{stepCopy.pairBody}</p><p
							class="senly-checkout__stablecoin-divider"><span>{C.orLabel}</span></p
						><CopyButton
							id={copyId}
							value={pairing.uri}
							label={C.copyConnectionLinkLabel}
							copiedLabel={C.connectionLinkCopiedMessage}
							variant="block"
						/>{:else}<ConnectingRing
							icon={walletConnecting ? null : (wallet?.icon ?? null)}
							logo={walletConnecting ? WALLETCONNECT_LOGO : null}
							name={walletName}
							from={chosenIcon}
						/><p class="senly-checkout__stablecoin-text"
							>{fill(stepCopy.connectBody, { wallet: walletName })}</p
						>{/if}{:else if step === "switching_network"}{@render account()}<ConnectingRing
						icon={walletConnecting ? null : (wallet?.icon ?? null)}
						logo={walletConnecting ? WALLETCONNECT_LOGO : networkLogo}
						name={walletName}
					/><p class="senly-checkout__stablecoin-text"
						>{fill(
							context.note === "switch_unavailable"
								? stepCopy.switchUnavailableBody
								: stepCopy.switchBody,
							{ wallet: walletName, network: networkName },
						)}</p
					>{#if snapshot.matches({ switching_network: "waiting" })}<div
							class="senly-checkout__stablecoin-actions"
							><button
								type="button"
								class="senly-checkout__stablecoin-secondary"
								onclick={() => buyer({ type: "CHECK_AGAIN" })}>{C.checkAgainLabel}</button
							></div
						>{/if}{:else if step === "ready"}{@render account()}<dl
						class="senly-checkout__stablecoin-rows"
						><div class="senly-checkout__stablecoin-row"
							><dt>{C.amountLabel}</dt><dd
								><span class="senly-checkout__stablecoin-value" translate="no"
									>{fill(C.tokenAmount, { amount, asset })}</span
								></dd
							></div
						><div class="senly-checkout__stablecoin-row"
							><dt>{C.networkLabel}</dt><dd
								>{#if networkLogo}<LogoMark logo={networkLogo} size={16} />{/if}<span
									class="senly-checkout__stablecoin-value">{networkName}</span
								></dd
							></div
						>{#if attempt}<div class="senly-checkout__stablecoin-row"
								><dt>{C.toLabel}</dt><dd><AddressText address={attempt.address} short /></dd></div
							>{/if}</dl
					><p class="senly-checkout__stablecoin-fee"
						>{fill(C.reviewFeeNote, { fee_asset: network?.feeAsset ?? "" })}</p
					>{#if warning}{@render shortfall(warning)}{:else if !review.hideNotice}{@render errorNote()}{/if}<div class="senly-checkout__stablecoin-actions"
						><button
							type="button"
							class="senly-checkout__stablecoin-primary"
							onclick={() => buyer({ type: "CONFIRM_PAY" })}
							>{fill(review.payLabel, { amount, asset })}</button
						></div
					>{:else if step === "awaiting_signature"}{const address = $derived(attempt
						? splitAddress(attempt.address)
						: null)}{const appLink = $derived(handheld && context.appLink && isOpenableHref(context.appLink)
							? context.appLink
							: null)}<ConnectingRing
						icon={walletConnecting ? null : (wallet?.icon ?? null)}
						logo={walletConnecting ? WALLETCONNECT_LOGO : null}
						name={walletName}
					/><p class="senly-checkout__stablecoin-text"
						>{fill(stepCopy.approveBody, {
							wallet: walletName,
							amount,
							asset,
							first6: address?.start ?? "",
							last6: address?.end ?? "",
						})}</p
					>{#if appLink}<div class="senly-checkout__stablecoin-actions"
							><a
								class="senly-checkout__stablecoin-secondary"
								href={appLink}
								onclick={() => opened(appLink)}
								>{fill(C.openWalletLabel, { wallet: walletName })}</a
							></div
						>{/if}{@render fallbackNote()}{:else if step === "submitted"}{const known = $derived((attempt?.txId ?? context.txId ?? null) !== null)}<ProgressTrack
						stage={known ? "sent" : null}
						labels={TRACK_LABELS}
						name={C.progressName}
					/><p class="senly-checkout__stablecoin-text"
						>{known
							? fill(C.sentBody, { network: networkName })
							: fill(C.sentUnknownBody, { network: networkName })}</p
					>{@render delayedNote()}{:else if step === "showing_instructions"}{#if attempt}<SendStep
							{id}
							{attempt}
							{amount}
							{asset}
							{networkName}
							{networkLogo}
							paymentUriVerified={network?.paymentUriVerified === true}
							qrShown={context.qrShown}
							feeNote={network ? stablecoinSendFeeNote(network, asset) : null}
							{amountCard}
							notes={sendNotes}
							onShowQr={() => buyer({ type: "SHOW_QR" })}
							onReport={(txId) => buyer({ type: "REPORT_TRANSACTION", txId })}
						/>{:else}{@render spinner()}{/if}{:else if step === "detected" || step === "confirming"}<ProgressTrack
						stage="seen"
						labels={TRACK_LABELS}
						name={C.progressName}
					/>{@render delayedNote()}{:else if step === "expired" || step === "failed"}{@render status(
						"error",
						step === "expired" ? C.expiredBody : C.failedBody,
					)}<div class="senly-checkout__stablecoin-actions"
						><button
							type="button"
							class="senly-checkout__stablecoin-primary"
							onclick={() => buyer({ type: "CHANGE_ASSET" })}
							>{step === "expired" ? C.startAgainLabel : C.tryAgainLabel}</button
						></div
					>{:else if step === "under_review"}{@render status("neutral", C.underReviewBody)}{/if}</div
			>{/key}</div
	><p class="senly-checkout__sr-only" role="status" aria-live="polite">{announcement}</p></div
>

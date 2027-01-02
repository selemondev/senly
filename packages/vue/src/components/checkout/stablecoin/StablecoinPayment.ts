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
	type NetworkLogo,
	readEnvironment,
	splitAddress,
	STABLECOIN_CHECKOUT_DEFAULTS as C,
	stablecoinSendFeeNote,
	type StablecoinAttemptView,
	type StablecoinFamilyClient,
	type StablecoinFundingLinks,
	stablecoinAssetColor,
	stablecoinAssetLogo,
	createWalletBalanceMonitor,
	type WalletBalanceReading,
	walletPaymentReview,
	stablecoinNetworkColor,
	stablecoinNetworkLogo,
	WALLETCONNECT_LOGO,
	type WalletFlowEvent,
	walletCountdownMs,
	watchWalletCountdown,
	type WalletFlowNote,
	type WalletFlowStep,
	type WalletInfo,
	walletFlowMachine,
	walletFlowState,
	walletFlowStep,
	walletReservationPhase,
	walletsSharingName,
} from "@senly/billing-core";
import { Alert, AlertDescription, AlertTitle } from "@senly/ui/vue/alert";
import { buttonVariants } from "@senly/ui/vue/button";
import type { PropType, VNode, VNodeChild } from "vue";
import {
	computed,
	defineComponent,
	h,
	onBeforeUnmount,
	onMounted,
	onUpdated,
	ref,
	shallowRef,
	useId,
	watch,
} from "vue";

import { useMachineActor } from "../../../internal/machine-actor";
import { LogoMark } from "../NetworkLogos";
import AddressText from "./AddressText";
import AmountCard from "./AmountCard";
import AssetChoice from "./AssetChoice";
import ConnectingRing from "./ConnectingRing";
import CopyButton from "./CopyButton";
import { Note, Spinner, Status } from "./notes";
import ProgressTrack from "./ProgressTrack";
import QrCode from "./QrCode";
import SendStep from "./SendStep";
import StepHeader from "./StepHeader";
import { tintStyle } from "./tint";
import { WalletRow } from "./WalletRow";

function paymentIcon(d: string) {
	return h(
		"svg",
		{
			"aria-hidden": "true",
			width: 16,
			height: 16,
			viewBox: "0 0 16 16",
			fill: "none",
			stroke: "currentColor",
			"stroke-width": 1.5,
			"stroke-linecap": "round",
			"stroke-linejoin": "round",
		},
		[h("path", { d })],
	);
}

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

const TRACK_LABELS = {
	sent: C.sentStopLabel,
	seen: C.seenStopLabel,
	final: C.finalStopLabel,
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

function useAppLinkFallback() {
	const shown = ref(false);
	let timer: ReturnType<typeof setTimeout> | undefined;
	const cancel = () => {
		if (document.visibilityState === "hidden") clearTimeout(timer);
	};
	onMounted(() => {
		document.addEventListener("visibilitychange", cancel);
		window.addEventListener("pagehide", cancel);
	});
	onBeforeUnmount(() => {
		clearTimeout(timer);
		document.removeEventListener("visibilitychange", cancel);
		window.removeEventListener("pagehide", cancel);
	});
	const reset = () => {
		clearTimeout(timer);
		shown.value = false;
	};
	const opened = (href: string) => {
		reset();
		if (/^https?:/i.test(href)) return;
		timer = setTimeout(() => {
			if (document.visibilityState === "visible") shown.value = true;
		}, APP_LINK_FALLBACK_MS);
	};
	return { shown, opened, reset };
}

export default defineComponent({
	name: "StablecoinPayment",
	props: {
		client: {
			// SAFETY: Vue checks the runtime Object type; callers pass a typed CheckoutClient.
			type: Object as PropType<CheckoutClient>,
			required: true,
		},
		wallets: {
			// SAFETY: Vue checks the runtime Array type; callers pass typed StablecoinFamilyClient entries.
			type: Array as PropType<readonly StablecoinFamilyClient[]>,
			required: true,
		},
		checkWalletBalance: Boolean,
		fundingLinks: {
			// SAFETY: Vue checks the runtime Object type. Billing Core validates the selected link.
			type: Object as PropType<StablecoinFundingLinks>,
		},
		customer: {
			// SAFETY: Vue checks the runtime Object type; callers pass a typed checkout customer payload.
			type: Object as PropType<CheckoutPayInput["customer"]>,
			required: true,
		},
		validateContact: {
			// SAFETY: Vue checks the runtime Function type; callers pass a typed contact-validation callback.
			type: Function as PropType<() => CheckoutPayInput["customer"] | null>,
			required: true,
		},
		onLockChange: {
			// SAFETY: Vue checks the runtime Function type; callers pass a typed lock-change callback.
			type: Function as PropType<(locked: boolean) => void>,
			required: true,
		},
		onPaid: {
			// SAFETY: Vue checks the runtime Function type; callers pass a typed receipt callback.
			type: Function as PropType<(receipt: StablecoinReceipt | null) => void>,
			required: true,
		},
	},
	setup(props) {
		const id = useId();
		const client = props.client;
		const clientSnapshot = shallowRef(client.getSnapshot());
		const unsubscribe = client.subscribe(() => {
			clientSnapshot.value = client.getSnapshot();
		});
		const environment = readEnvironment(
			window.matchMedia ? (query) => window.matchMedia(query) : undefined,
		);
		const option = client
			.getSnapshot()
			.options.value.find((entry) => entry.type === "stablecoin");
		const actor = useMachineActor(walletFlowMachine, {
			transport: client.transport,
			networks: option?.networks ?? [],
			families: props.wallets,
			handheld: environment.handheld,
			createIdempotencyKey: idempotencyKey,
			customer: props.customer,
		});
		const send = actor.send;

		let buyerActed = false;
		let buyerStarted = false;
		let resumed = false;
		let direction: "forward" | "back" = "forward";
		let chosenIcon: IconRect | null = null;
		const buyer = (event: WalletFlowEvent) => {
			buyerStarted = true;
			buyerActed = true;
			direction =
				event.type === "BACK" || event.type === "CHANGE_ASSET"
					? "back"
					: "forward";
			send(event);
			setTimeout(() => {
				buyerActed = false;
			}, 0);
		};

		let stopPoll: (() => void) | undefined;
		onMounted(() => {
			stopPoll = client.pollAttempt();
		});
		onBeforeUnmount(() => {
			unsubscribe();
			stopPoll?.();
			disconnectWalletFlow(actor.snapshot.value).catch(() => undefined);
		});

		const polledAttempt = computed(() =>
			clientSnapshot.value.attempt?.type === "stablecoin"
				? clientSnapshot.value.attempt
				: null,
		);
		const followAttempt = (view: StablecoinAttemptView | null) => {
			if (!view) return;
			const state = walletFlowState(actor.snapshot.value);
			if (
				!resumed &&
				!buyerStarted &&
				(state === "choosing_asset" || state === "loading_options")
			) {
				resumed = true;
				send({ type: "RESUME" });
				return;
			}
			send({ type: "ATTEMPT_VIEW", view });
		};
		onMounted(() => followAttempt(polledAttempt.value));
		watch(polledAttempt, followAttempt);

		const step = computed(() => walletFlowStep(actor.snapshot.value));
		const panel = computed(() =>
			step.value === "reserving" ? "choosing_asset" : step.value,
		);
		const attempt = computed(() => actor.snapshot.value.context.attempt);
		const delayed = computed(() => attempt.value?.networkDelayed === true);

		const now = ref(Date.now());
		watch(
			[step, () => actor.snapshot.value.context.attemptDeadline],
			([current, deadline], _, onCleanup) => {
				const stop = watchWalletCountdown(current, deadline, (value) => {
					now.value = value;
				});
				if (stop) onCleanup(stop);
			},
			{ immediate: true },
		);
		const remainingTime = computed(() =>
			walletCountdownMs(actor.snapshot.value.context, now.value),
		);
		const reading = shallowRef<WalletBalanceReading | null>(null);
		const monitor = createWalletBalanceMonitor((value) => {
			reading.value = value;
		});
		const enabled = computed(
			() => props.checkWalletBalance && (remainingTime.value ?? 0) > 0,
		);
		watch(
			[enabled, step, actor.snapshot],
			([active, current, snapshot]) => {
				monitor.update(active, current, snapshot.context);
			},
			{ immediate: true },
		);
		onBeforeUnmount(monitor.stop);

		const fallback = useAppLinkFallback();
		watch(
			step,
			(current) => props.onLockChange(LOCKED_STEPS[current] === true),
			{ immediate: true },
		);
		onBeforeUnmount(() => props.onLockChange(false));
		watch(step, () => fallback.reset());

		const view = computed(() => {
			const context = actor.snapshot.value.context;
			const { network, wallet, pairing, handheld } = context;
			const current = context.attempt;
			const asset = context.asset?.symbol ?? current?.asset ?? "";
			const amount = current
				? formatTokenAmount(current.remaining, current.decimals)
				: "";
			const walletName = wallet?.name ?? "";
			const networkName = network?.name ?? "";
			const walletConnecting = wallet?.via === "walletconnect";
			const payTitle = fill(C.payTitle, { amount, asset });
			const titles: Record<WalletFlowStep, string> = {
				loading_options: C.chooseAssetTitle,
				options_unavailable: C.chooseAssetTitle,
				resuming: C.chooseAssetTitle,
				choosing_asset: C.chooseAssetTitle,
				reserving: C.chooseAssetTitle,
				choosing_method: payTitle,
				discovering: handheld ? payTitle : C.connectWalletTitle,
				choosing_wallet: C.connectWalletTitle,
				phone_list: payTitle,
				no_wallet: C.noWalletTitle,
				connecting:
					walletConnecting && pairing
						? handheld
							? C.connectWalletTitle
							: C.connectPhoneWalletTitle
						: C.connectingTitle,
				switching_network: fill(C.switchNetworkTitle, {
					network: networkName,
				}),
				ready: C.reviewTitle,
				awaiting_signature: fill(C.approveTitle, { wallet: walletName }),
				submitted:
					(current?.txId ?? context.txId ?? null) === null
						? fill(C.sentUnknownTitle, { network: networkName })
						: C.sentTitle,
				showing_instructions: fill(C.sendTitle, { amount, asset }),
				detected: C.transferSeenTitle,
				confirming: C.confirmingTitle,
				succeeded: current
					? C.paidTitle
					: CHECKOUT_DEFAULTS.noPaymentRequiredTitle,
				failed: C.failedTitle,
				expired: C.expiredTitle,
				under_review: C.underReviewTitle,
			};
			const tint = network
				? stablecoinNetworkColor(network.id)
				: asset
					? stablecoinAssetColor(asset)
					: null;
			return {
				context,
				asset,
				amount,
				walletName,
				networkName,
				walletConnecting,
				title: titles[step.value],
				tint,
			};
		});

		const headingRef = shallowRef<Element | null>(null);
		const stepRef = ref<HTMLDivElement | null>(null);
		const bodyRef = ref<HTMLDivElement | null>(null);
		let focusInside = false;
		const announcement = ref("");
		const focusHeading = () => {
			if (headingRef.value instanceof HTMLElement) headingRef.value.focus();
		};
		watch(
			() => `${panel.value}:${view.value.title}`,
			() => {
				announcement.value = view.value.title;
				const active = document.activeElement;
				const lost =
					focusInside && (active === null || active === document.body);
				if (buyerActed || lost) focusHeading();
			},
			{ flush: "post" },
		);
		const keepFocus = () => {
			const active = document.activeElement;
			if (
				(buyerActed || focusInside) &&
				(active === null || active === document.body)
			)
				focusHeading();
		};

		const height = ref<number | null>(null);
		const animating = ref(false);
		let observer: ResizeObserver | undefined;
		let settleTimer: ReturnType<typeof setTimeout> | undefined;
		onMounted(() => {
			const element = stepRef.value;
			if (!element || typeof ResizeObserver === "undefined") return;
			let last = element.offsetHeight;
			height.value = last;
			observer = new ResizeObserver(() => {
				const next = element.offsetHeight;
				if (next === last) return;
				last = next;
				height.value = next;
				animating.value = true;
				clearTimeout(settleTimer);
				settleTimer = setTimeout(() => {
					animating.value = false;
				}, HEIGHT_SETTLE_MS);
			});
			observer.observe(element);
		});
		onBeforeUnmount(() => {
			observer?.disconnect();
			clearTimeout(settleTimer);
		});

		const bodyKey = computed(() =>
			PROGRESS_STEPS[panel.value] ? "progress" : panel.value,
		);
		let lastBody: { key: string; node: HTMLElement; top: number } | null = null;
		const trackBody = () => {
			const element = bodyRef.value;
			const container = stepRef.value;
			if (!element || !container) return;
			const previous = lastBody;
			const key = bodyKey.value;
			if (previous && previous.key !== key) {
				const way = direction;
				element.dataset.enter = way;
				const ghost = previous.node;
				ghost.classList.add("senly-checkout__stablecoin-body--leaving");
				ghost.dataset.leave = way;
				if (
					previous.key === "connecting" &&
					(key === "ready" || key === "switching_network")
				)
					ghost.dataset.connected = "";
				ghost.setAttribute("aria-hidden", "true");
				ghost.inert = true;
				ghost.style.top = `${previous.top}px`;
				for (const node of ghost.querySelectorAll("[id], [role]")) {
					node.removeAttribute("id");
					node.removeAttribute("role");
				}
				container.appendChild(ghost);
				setTimeout(() => ghost.remove(), STEP_EXIT_MS);
			}
			direction = "forward";
			const clone = element.cloneNode(true);
			if (clone instanceof HTMLElement)
				lastBody = { key, node: clone, top: element.offsetTop };
		};
		onMounted(() => {
			keepFocus();
			trackBody();
		});
		onUpdated(() => {
			keepFocus();
			trackBody();
		});

		watch(step, (current) => {
			if (current !== "succeeded") return;
			stopPoll?.();
			stopPoll = undefined;
			const { context, asset, networkName, tint } = view.value;
			if (!context.attempt) return props.onPaid(null);
			const network = context.network;
			const paidTxId = context.attempt.txId ?? context.txId ?? null;
			props.onPaid({
				paidWith: networkName
					? fill(C.paidWithTemplate, { asset, network: networkName })
					: asset,
				reference: paidTxId ? shortId(paidTxId) : null,
				explorerHref:
					network && paidTxId
						? explorerTxUrl(network.explorerTxUrl, paidTxId)
						: null,
				explorerLabel: network
					? fill(C.viewOnExplorerLabel, { explorer: network.explorerName })
					: null,
				tint,
			});
		});

		const primary = (label: string, event: WalletFlowEvent) =>
			h(
				"button",
				{
					type: "button",
					class: "senly-checkout__stablecoin-primary",
					onClick: () => buyer(event),
				},
				label,
			);
		const secondary = (label: string, event: WalletFlowEvent) =>
			h(
				"button",
				{
					type: "button",
					class: "senly-checkout__stablecoin-secondary",
					onClick: () => buyer(event),
				},
				label,
			);
		const actions = (children: VNode[]) =>
			h("div", { class: "senly-checkout__stablecoin-actions" }, children);
		const text = (value: string) =>
			h("p", { class: "senly-checkout__stablecoin-text" }, value);
		const divider = () =>
			h("p", { class: "senly-checkout__stablecoin-divider" }, [
				h("span", C.orLabel),
			]);

		return () => {
			const snapshot = actor.snapshot.value;
			const current = step.value;
			const {
				context,
				asset,
				amount,
				walletName,
				networkName,
				walletConnecting,
				title,
				tint,
			} = view.value;
			const { network, wallet, pairing, handheld } = context;
			const attemptView = context.attempt;
			const stepCopy = { ...C.walletStepCopy, ...context.client?.copy };
			const remainingMs = remainingTime.value;
			const countdown =
				remainingMs === null ? null : formatCountdown(remainingMs);

			const noteText = (note: WalletFlowNote): string | null => {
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
			};
			const noteMessage = noteText(context.note);
			const note =
				noteMessage && current !== "switching_network"
					? h(Note, { tone: "error" }, () => noteMessage)
					: null;
			const delayedNote = delayed.value
				? h(Note, { tone: "warning" }, () =>
						fill(C.networkDelayedNote, { network: networkName }),
					)
				: null;
			const fallbackNote = fallback.shown.value
				? h(Note, { tone: "info" }, () => C.linkFallbackNote)
				: null;
			const networkLogo = network ? stablecoinNetworkLogo(network.id) : null;
			const amountCard = attemptView
				? h(AmountCard, {
						amount,
						asset,
						assetLogo: stablecoinAssetLogo(asset),
						fiat: fill(C.fiatAmount, {
							currency: "USD",
							amount: fiatAmount(amount),
						}),
						countdown,
						countdownLabel: fill(C.reservedFor, { time: countdown ?? "" }),
						paused: delayed.value,
					})
				: null;
			const ownIcon = walletConnecting ? null : (wallet?.icon ?? null);

			const sharedNames = walletsSharingName(context.wallets);
			const walletRow = (entry: WalletInfo, phone: boolean) => {
				const onSelect = (rect: IconRect | null) => {
					chosenIcon = rect;
					buyer({ type: "CHOOSE_WALLET", walletId: entry.id });
				};
				if (entry.via === "walletconnect")
					return h(WalletRow, {
						key: entry.id,
						name: phone ? C.anotherWalletLabel : C.otherWalletsLabel,
						detail: C.walletConnectLabel,
						accessibleName: phone ? C.anotherWalletName : C.otherWalletsLabel,
						icon: null,
						logo: WALLETCONNECT_LOGO,
						onSelect,
					});
				const injected = entry.via === "injected";
				const shared = sharedNames.has(entry.id);
				const accessibleName = fill(
					injected ? C.installedWalletName : C.phoneWalletName,
					{ wallet: entry.name },
				);
				return h(WalletRow, {
					key: entry.id,
					name: entry.name,
					detail: shared
						? C.sharedNameLabel
						: injected
							? C.installedLabel
							: C.onThisPhoneLabel,
					detailWarning: shared,
					accessibleName: shared
						? fill(C.sharedNameWalletName, { wallet: accessibleName })
						: accessibleName,
					icon: entry.icon,
					onSelect,
				});
			};
			const linkRow = (
				key: string | undefined,
				name: string,
				accessibleName: string,
				href: string,
				logo: NetworkLogo | null = null,
			) =>
				h(WalletRow, {
					key,
					name,
					accessibleName,
					icon: null,
					logo,
					href,
					onSelect: () => fallback.opened(href),
				});

			const account = context.session
				? h("div", { class: "senly-checkout__stablecoin-account" }, [
						h(
							"span",
							{
								class: "senly-checkout__stablecoin-account-address",
								title: context.session.account,
								translate: "no",
							},
							shortId(context.session.account),
						),
						h(
							"button",
							{
								type: "button",
								class: "senly-checkout__stablecoin-link",
								onClick: () => buyer({ type: "CHANGE_ASSET" }),
							},
							C.disconnectLabel,
						),
					])
				: null;

			let body: VNodeChild;
			switch (current) {
				case "loading_options":
				case "resuming":
				case "discovering":
				case "succeeded":
					body = h(Spinner);
					break;
				case "options_unavailable":
					body = [
						h(
							Note,
							{ tone: "error" },
							() => CHECKOUT_DEFAULTS.paymentUnavailableMessage,
						),
						actions([secondary(C.checkAgainLabel, { type: "CHECK_AGAIN" })]),
					];
					break;
				case "reserving":
				case "choosing_asset":
					body = h(AssetChoice, {
						reservation: walletReservationPhase(snapshot),
						id,
						networks: context.networks,
						note,
						onContinue: (choice: { network: string; asset: string }) => {
							const contact = props.validateContact();
							if (!contact) return;
							buyer({ type: "CHOOSE_ASSET", ...choice, customer: contact });
						},
					});
					break;
				case "choosing_method":
					body = [
						amountCard,
						note,
						actions([
							primary(C.connectWalletLabel, { type: "PAY_WITH_WALLET" }),
							secondary(C.payBySendingLabel, { type: "PAY_BY_SENDING" }),
						]),
					];
					break;
				case "choosing_wallet": {
					const installed = context.wallets.filter(
						(entry) => entry.via !== "walletconnect",
					);
					const others = context.wallets.filter(
						(entry) => entry.via === "walletconnect",
					);
					body = [
						h("div", { class: "senly-checkout__stablecoin-list" }, [
							...installed.map((entry) => walletRow(entry, false)),
							...others.map((entry) => walletRow(entry, false)),
						]),
						note,
						h("div", { class: "senly-checkout__stablecoin-footer" }, [
							h(
								"button",
								{
									type: "button",
									class: "senly-checkout__stablecoin-link",
									onClick: () => buyer({ type: "PAY_BY_SENDING" }),
								},
								C.noWalletLinkLabel,
							),
						]),
					];
					break;
				}
				case "phone_list": {
					const links =
						typeof window !== "undefined"
							? (context.client?.deepLinks?.({ url: window.location.href }) ??
								[])
							: [];
					const uri =
						attemptView?.paymentUri && network?.paymentUriVerified
							? isOpenableHref(attemptView.paymentUri)
								? attemptView.paymentUri
								: null
							: null;
					const local = context.wallets.filter(
						(entry) => entry.via !== "walletconnect",
					);
					const remote = context.wallets.filter(
						(entry) => entry.via === "walletconnect",
					);
					body = [
						amountCard,
						h("div", { class: "senly-checkout__stablecoin-list" }, [
							...local.map((entry) => walletRow(entry, true)),
							...links.flatMap((link) =>
								isOpenableHref(link.href)
									? [
											linkRow(
												`link-${link.walletId}`,
												fill(C.openInWalletLabel, { wallet: link.name }),
												fill(C.openInWalletName, { wallet: link.name }),
												link.href,
											),
										]
									: [],
							),
							uri
								? linkRow(
										undefined,
										C.sendFromPhoneWalletLabel,
										C.sendFromPhoneWalletLabel,
										uri,
									)
								: null,
							...remote.map((entry) => walletRow(entry, true)),
							h(WalletRow, {
								name: C.copyAmountAndAddressLabel,
								accessibleName: C.copyAmountAndAddressLabel,
								icon: null,
								onSelect: () => buyer({ type: "PAY_BY_SENDING" }),
							}),
							h(WalletRow, {
								name: C.payFromAnotherDeviceLabel,
								accessibleName: C.payFromAnotherDeviceLabel,
								icon: null,
								onSelect: () => buyer({ type: "SHOW_QR" }),
							}),
						]),
						fallbackNote,
						note,
					];
					break;
				}
				case "no_wallet":
					body = [
						text(stepCopy.noWalletBody),
						actions([
							primary(C.payBySendingLabel, { type: "PAY_BY_SENDING" }),
							secondary(C.checkAgainLabel, { type: "CHECK_AGAIN" }),
						]),
					];
					break;
				case "connecting": {
					const copyId = `${id}-connection-link`;
					if (walletConnecting && pairing && handheld) {
						const other = isOpenableHref(pairing.uri) ? pairing.uri : null;
						body = [
							h("div", { class: "senly-checkout__stablecoin-list" }, [
								...pairing.links.flatMap((link) =>
									isOpenableHref(link.href)
										? [
												linkRow(
													link.walletId,
													fill(C.openWalletLabel, { wallet: link.name }),
													fill(C.openWalletLabel, { wallet: link.name }),
													link.href,
												),
											]
										: [],
								),
								other
									? linkRow(
											undefined,
											C.otherWalletLabel,
											C.otherWalletLabel,
											other,
											WALLETCONNECT_LOGO,
										)
									: null,
							]),
							h(CopyButton, {
								value: pairing.uri,
								label: C.copyConnectionLinkLabel,
								copiedLabel: C.connectionLinkCopiedMessage,
								variant: "block",
							}),
							fallbackNote,
						];
					} else if (walletConnecting && pairing) {
						body = [
							h(QrCode, {
								value: pairing.uri,
								mark: WALLETCONNECT_LOGO,
								label: C.pairingQrName,
								describedBy: copyId,
							}),
							text(stepCopy.pairBody),
							divider(),
							h(CopyButton, {
								id: copyId,
								value: pairing.uri,
								label: C.copyConnectionLinkLabel,
								copiedLabel: C.connectionLinkCopiedMessage,
								variant: "block",
							}),
						];
					} else {
						body = [
							h(ConnectingRing, {
								icon: ownIcon,
								logo: walletConnecting ? WALLETCONNECT_LOGO : null,
								name: walletName,
								from: chosenIcon,
							}),
							text(fill(stepCopy.connectBody, { wallet: walletName })),
						];
					}
					break;
				}
				case "switching_network": {
					const waiting = snapshot.matches({ switching_network: "waiting" });
					body = [
						account,
						h(ConnectingRing, {
							icon: ownIcon,
							logo: walletConnecting ? WALLETCONNECT_LOGO : networkLogo,
							name: walletName,
						}),
						text(
							fill(
								context.note === "switch_unavailable"
									? stepCopy.switchUnavailableBody
									: stepCopy.switchBody,
								{ wallet: walletName, network: networkName },
							),
						),
						waiting
							? actions([secondary(C.checkAgainLabel, { type: "CHECK_AGAIN" })])
							: null,
					];
					break;
				}
				case "ready": {
					const review = walletPaymentReview(
						current,
						context,
						props.fundingLinks,
						enabled.value ? reading.value : null,
						remainingMs,
					);
					const { warning } = review;
					const link = warning?.link;
					body = [
						account,
						h("dl", { class: "senly-checkout__stablecoin-rows" }, [
							h("div", { class: "senly-checkout__stablecoin-row" }, [
								h("dt", C.amountLabel),
								h("dd", [
									h(
										"span",
										{
											class: "senly-checkout__stablecoin-value",
											translate: "no",
										},
										fill(C.tokenAmount, { amount, asset }),
									),
								]),
							]),
							h("div", { class: "senly-checkout__stablecoin-row" }, [
								h("dt", C.networkLabel),
								h("dd", [
									networkLogo
										? h(LogoMark, { logo: networkLogo, size: 16 })
										: null,
									h(
										"span",
										{ class: "senly-checkout__stablecoin-value" },
										networkName,
									),
								]),
							]),
							attemptView
								? h("div", { class: "senly-checkout__stablecoin-row" }, [
										h("dt", C.toLabel),
										h("dd", [
											h(AddressText, {
												address: attemptView.address,
												short: true,
											}),
										]),
									])
								: null,
						]),
						h(
							"p",
							{ class: "senly-checkout__stablecoin-fee" },
							fill(C.reviewFeeNote, { fee_asset: network?.feeAsset ?? "" }),
						),
						warning
							? h(
									Alert,
									{
										variant: "warning",
										"data-surface": "subtle",
										class: "senly-checkout__shortfall",
									},
									() => [
										paymentIcon(
											"M7.13 2.5a1 1 0 0 1 1.74 0l5.5 9.5a1 1 0 0 1-.87 1.5H2.5a1 1 0 0 1-.87-1.5zM8 6.25v3M8 11.25h.01",
										),
										h(AlertTitle, () => warning.title),
										h(AlertDescription, () => [
											h("span", warning.body),
											link
												? h(
														"div",
														{ class: "senly-checkout__funding-action" },
														[
															h(
																"a",
																{
																	class: buttonVariants({
																		variant: "outline",
																		size: "sm",
																		class: "senly-checkout__funding-link",
																	}),
																	href: link.href,
																	target: "_blank",
																	rel: "noopener noreferrer",
																	referrerpolicy: "no-referrer",
																	"aria-label": fill(C.fundingLinkLabel, {
																		host: link.hostname,
																	}),
																},
																[
																	C.fundingAction,
																	paymentIcon("M4 12 12 4M5 4h7v7"),
																],
															),
															h("bdi", { translate: "no" }, link.hostname),
														],
													)
												: null,
										]),
									],
								)
							: review.hideNotice
								? null
								: note,
						actions([
							primary(fill(review.payLabel, { amount, asset }), {
								type: "CONFIRM_PAY",
							}),
						]),
					];
					break;
				}
				case "awaiting_signature": {
					const address = attemptView
						? splitAddress(attemptView.address)
						: null;
					const appLink =
						handheld && context.appLink && isOpenableHref(context.appLink)
							? context.appLink
							: null;
					body = [
						h(ConnectingRing, {
							icon: ownIcon,
							logo: walletConnecting ? WALLETCONNECT_LOGO : null,
							name: walletName,
						}),
						text(
							fill(stepCopy.approveBody, {
								wallet: walletName,
								amount,
								asset,
								first6: address?.start ?? "",
								last6: address?.end ?? "",
							}),
						),
						appLink
							? actions([
									h(
										"a",
										{
											class: "senly-checkout__stablecoin-secondary",
											href: appLink,
											onClick: () => fallback.opened(appLink),
										},
										fill(C.openWalletLabel, { wallet: walletName }),
									),
								])
							: null,
						fallbackNote,
					];
					break;
				}
				case "submitted": {
					const known = (attemptView?.txId ?? context.txId ?? null) !== null;
					body = [
						h(ProgressTrack, {
							stage: known ? "sent" : null,
							labels: TRACK_LABELS,
							name: C.progressName,
						}),
						text(
							fill(known ? C.sentBody : C.sentUnknownBody, {
								network: networkName,
							}),
						),
						delayedNote,
					];
					break;
				}
				case "showing_instructions":
					body = attemptView
						? h(SendStep, {
								id,
								attempt: attemptView,
								amount,
								asset,
								networkName,
								networkLogo,
								paymentUriVerified: network?.paymentUriVerified === true,
								qrShown: context.qrShown,
								feeNote: network ? stablecoinSendFeeNote(network, asset) : null,
								amountCard,
								notes: [delayedNote, note],
								onShowQr: () => buyer({ type: "SHOW_QR" }),
								onReport: (txId: string) =>
									buyer({ type: "REPORT_TRANSACTION", txId }),
							})
						: h(Spinner);
					break;
				case "detected":
				case "confirming":
					body = [
						h(ProgressTrack, {
							stage: "seen",
							labels: TRACK_LABELS,
							name: C.progressName,
						}),
						delayedNote,
					];
					break;
				case "expired":
				case "failed":
					body = [
						h(Status, { tone: "error" }, () =>
							current === "expired" ? C.expiredBody : C.failedBody,
						),
						actions([
							primary(
								current === "expired" ? C.startAgainLabel : C.tryAgainLabel,
								{ type: "CHANGE_ASSET" },
							),
						]),
					];
					break;
				case "under_review":
					body = h(Status, { tone: "neutral" }, () => C.underReviewBody);
					break;
			}

			const back =
				current !== "ready" &&
				current !== "switching_network" &&
				snapshot.can({ type: "BACK" });

			return h(
				"div",
				{
					class: "senly-checkout__stablecoin",
					"data-step": current,
					"data-animating": animating.value ? "" : undefined,
					"aria-busy": LOADING_STEPS[current] || undefined,
					style: {
						...tintStyle(tint),
						...(height.value === null
							? undefined
							: { height: `${height.value}px` }),
					},
					onFocusin: () => {
						focusInside = true;
					},
					onFocusout: (event: FocusEvent) => {
						const next = event.relatedTarget;
						if (
							next instanceof Node &&
							event.currentTarget instanceof Node &&
							!event.currentTarget.contains(next)
						)
							focusInside = false;
					},
				},
				[
					h("div", { ref: stepRef, class: "senly-checkout__stablecoin-step" }, [
						h(StepHeader, {
							title,
							backLabel:
								current === "choosing_method"
									? C.changeNetworkLabel
									: C.backLabel,
							titleRef: (element: Element | null) => {
								headingRef.value = element;
							},
							onBack: back ? () => buyer({ type: "BACK" }) : undefined,
						}),
						h(
							"div",
							{
								key: bodyKey.value,
								ref: bodyRef,
								class: "senly-checkout__stablecoin-body",
							},
							body,
						),
					]),
					h(
						"p",
						{
							class: "senly-checkout__sr-only",
							role: "status",
							"aria-live": "polite",
						},
						announcement.value,
					),
				],
			);
		};
	},
});

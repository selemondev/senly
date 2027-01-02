import {
	CHECKOUT_DEFAULTS,
	type CheckoutClient,
	type CheckoutPayInput,
	explorerTxUrl,
	disconnectWalletFlow,
	fill,
	formatCountdown,
	formatTokenAmount,
	type IconRect,
	type NetworkLogo,
	isOpenableHref,
	readEnvironment,
	splitAddress,
	STABLECOIN_CHECKOUT_DEFAULTS,
	stablecoinFeeNote,
	createWalletBalanceMonitor,
	type WalletBalanceReading,
	walletPaymentReview,
	stablecoinSendFeeNote,
	type StablecoinAttemptView,
	type StablecoinFamilyClient,
	type StablecoinFundingLinks,
	type StablecoinNetworkOption,
	stablecoinAssetColor,
	stablecoinAssetLogo,
	stablecoinNetworkColor,
	stablecoinNetworkLogo,
	WALLETCONNECT_LOGO,
	type WalletFlowEvent,
	type WalletFlowContext,
	walletCountdownMs,
	watchWalletCountdown,
	type WalletFlowNote,
	type WalletFlowStep,
	type WalletInfo,
	walletFlowMachine,
	walletFlowState,
	walletFlowStep,
	walletReservationPhase,
	type ReservationPhase,
	walletsSharingName,
} from "@senly/billing-core";
import { Alert, AlertDescription, AlertTitle } from "@senly/ui/react/alert";
import { Button, buttonVariants } from "@senly/ui/react/button";
import {
	type CSSProperties,
	type ReactNode,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";

import { useMachineActor } from "../machine-actor";
import { AddressText } from "./address-text";
import { AmountCard } from "./amount-card";
import { ConnectingRing } from "./connecting-ring";
import { CopyButton } from "./copy-button";
import { LogoMark } from "./logo";
import { ProgressTrack } from "./progress-track";
import { QrCode } from "./qr-code";
import { StepHeader } from "./step-header";
import { WalletRow } from "./wallet-row";

const C = STABLECOIN_CHECKOUT_DEFAULTS;
const STEP_EXIT_MS = 220;

const PROGRESS_STEPS: Partial<Record<WalletFlowStep, true>> = {
	submitted: true,
	detected: true,
	confirming: true,
};
const APP_LINK_FALLBACK_MS = 1500;
const HEIGHT_SETTLE_MS = 320;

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

export type StablecoinPaymentProps = {
	client: CheckoutClient;
	wallets: readonly StablecoinFamilyClient[];
	checkWalletBalance: boolean;
	fundingLinks?: StablecoinFundingLinks;
	customer: CheckoutPayInput["customer"];
	validateContact: () => CheckoutPayInput["customer"] | null;
	onLockChange: (locked: boolean) => void;
	onPaid: (receipt: StablecoinReceipt | null) => void;
};

function shortId(value: string): string {
	const { start, end } = splitAddress(value);
	return value.length > start.length + end.length ? `${start}…${end}` : value;
}

function tintStyle(tint: string | null): CSSProperties | undefined {
	if (!tint) return undefined;
	const style: CSSProperties & Record<`--${string}`, string> = {
		"--senly-stablecoin-tint": tint,
	};
	return style;
}

function idempotencyKey(): string {
	return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
}

function fiatAmount(tokenAmount: string): string {
	const [whole, fraction = ""] = tokenAmount.split(".");
	return `${whole}.${fraction.padEnd(2, "0").slice(0, 2)}`;
}

function useRemainingMs(
	step: WalletFlowStep,
	context: WalletFlowContext,
): number | null {
	const [now, setNow] = useState(() => Date.now());
	const deadline = context.attemptDeadline;
	useEffect(
		() => watchWalletCountdown(step, deadline, setNow),
		[step, deadline],
	);
	return walletCountdownMs(context, now);
}

function useAppLinkFallback() {
	const [shown, setShown] = useState(false);
	const timer = useRef<number | undefined>(undefined);
	useEffect(() => {
		const cancel = () => {
			if (document.visibilityState === "hidden")
				window.clearTimeout(timer.current);
		};
		document.addEventListener("visibilitychange", cancel);
		window.addEventListener("pagehide", cancel);
		return () => {
			window.clearTimeout(timer.current);
			document.removeEventListener("visibilitychange", cancel);
			window.removeEventListener("pagehide", cancel);
		};
	}, []);
	const reset = () => {
		window.clearTimeout(timer.current);
		setShown(false);
	};
	const opened = (href: string) => {
		reset();
		if (/^https?:/i.test(href)) return;
		timer.current = window.setTimeout(() => {
			if (document.visibilityState === "visible") setShown(true);
		}, APP_LINK_FALLBACK_MS);
	};
	return { shown, opened, reset };
}

function StatusIcon({ tone }: { tone: "success" | "error" | "neutral" }) {
	return (
		<svg
			viewBox="0 0 20 20"
			width="20"
			height="20"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			focusable="false"
		>
			<circle cx="10" cy="10" r="8.25" />
			{tone === "success" ? (
				<path d="M6.5 10.25l2.5 2.5 4.5-5" />
			) : tone === "error" ? (
				<path d="M7.5 7.5l5 5M12.5 7.5l-5 5" />
			) : (
				<path d="M10 5.75V10l2.75 1.75" />
			)}
		</svg>
	);
}

function Status({
	tone,
	children,
}: {
	tone: "success" | "error" | "neutral";
	children: ReactNode;
}) {
	return (
		<div className="senly-checkout__stablecoin-status" data-tone={tone}>
			<span className="senly-checkout__stablecoin-status-icon">
				<StatusIcon tone={tone} />
			</span>
			<p className="senly-checkout__stablecoin-status-body">{children}</p>
		</div>
	);
}

function Note({
	tone,
	children,
}: {
	tone: "error" | "warning" | "info";
	children: ReactNode;
}) {
	return (
		<p
			className="senly-checkout__stablecoin-note"
			data-tone={tone}
			role={tone === "error" ? "alert" : undefined}
		>
			{children}
		</p>
	);
}

function Spinner() {
	return (
		<div className="senly-checkout__stablecoin-status">
			<span className="senly-checkout__stablecoin-spinner" aria-hidden="true" />
		</div>
	);
}

export function StablecoinPayment({
	client,
	wallets,
	checkWalletBalance,
	fundingLinks,
	customer,
	validateContact,
	onLockChange,
	onPaid,
}: StablecoinPaymentProps) {
	const id = useId();
	const clientSnapshot = useSyncExternalStore(
		client.subscribe,
		client.getSnapshot,
		client.getSnapshot,
	);
	const [environment] = useState(() =>
		readEnvironment(
			window.matchMedia ? (query) => window.matchMedia(query) : undefined,
		),
	);
	const [snapshot, send] = useMachineActor(walletFlowMachine, () => {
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
	});
	const snapshotRef = useRef(snapshot);
	snapshotRef.current = snapshot;

	const buyerActed = useRef(false);
	const buyerStarted = useRef(false);
	const resumed = useRef(false);
	const direction = useRef<"forward" | "back">("forward");
	const chosenIcon = useRef<IconRect | null>(null);
	const buyer = (event: WalletFlowEvent) => {
		buyerStarted.current = true;
		buyerActed.current = true;
		direction.current =
			event.type === "BACK" || event.type === "CHANGE_ASSET"
				? "back"
				: "forward";
		send(event);
		window.setTimeout(() => {
			buyerActed.current = false;
		}, 0);
	};

	const step = walletFlowStep(snapshot);
	const panel = step === "reserving" ? "choosing_asset" : step;
	const succeeded = step === "succeeded";
	useEffect(
		() => (succeeded ? undefined : client.pollAttempt()),
		[client, succeeded],
	);
	useEffect(
		() => () => {
			disconnectWalletFlow(snapshotRef.current).catch(() => undefined);
		},
		[],
	);

	const polledAttempt =
		clientSnapshot.attempt?.type === "stablecoin"
			? clientSnapshot.attempt
			: null;
	useEffect(() => {
		if (!polledAttempt) return;
		const state = walletFlowState(snapshotRef.current);
		if (
			!resumed.current &&
			!buyerStarted.current &&
			(state === "choosing_asset" || state === "loading_options")
		) {
			resumed.current = true;
			send({ type: "RESUME" });
			return;
		}
		send({ type: "ATTEMPT_VIEW", view: polledAttempt });
	}, [polledAttempt, send]);

	const context = snapshot.context;
	const { attempt, network, wallet, pairing, handheld } = context;
	const asset = context.asset?.symbol ?? attempt?.asset ?? "";
	const amount = attempt
		? formatTokenAmount(attempt.remaining, attempt.decimals)
		: "";
	const walletName = wallet?.name ?? "";
	const networkName = network?.name ?? "";
	const stepCopy = { ...C.walletStepCopy, ...context.client?.copy };
	const walletConnecting = wallet?.via === "walletconnect";
	const delayed = attempt?.networkDelayed === true;
	const remainingMs = useRemainingMs(step, context);
	const reservedTime =
		remainingMs === null ? null : formatCountdown(remainingMs);
	const [reading, setReading] = useState<WalletBalanceReading | null>(null);
	const [monitor] = useState(() => createWalletBalanceMonitor(setReading));
	useEffect(() => monitor.stop, [monitor]);
	const enabled = checkWalletBalance && remainingMs !== null && remainingMs > 0;
	useEffect(
		() => monitor.update(enabled, step, context),
		[monitor, enabled, step, context],
	);
	const review = walletPaymentReview(
		step,
		context,
		fundingLinks,
		enabled ? reading : null,
		remainingMs,
	);
	const { warning } = review;
	const fallback = useAppLinkFallback();

	useEffect(() => {
		onLockChange(LOCKED_STEPS[step] === true);
	}, [step, onLockChange]);
	useEffect(() => () => onLockChange(false), [onLockChange]);
	const resetFallback = fallback.reset;
	useEffect(() => {
		resetFallback();
	}, [step]);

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
		switching_network: fill(C.switchNetworkTitle, { network: networkName }),
		ready: C.reviewTitle,
		awaiting_signature: fill(C.approveTitle, { wallet: walletName }),
		submitted:
			(attempt?.txId ?? context.txId ?? null) === null
				? fill(C.sentUnknownTitle, { network: networkName })
				: C.sentTitle,
		showing_instructions: fill(C.sendTitle, { amount, asset }),
		detected: C.transferSeenTitle,
		confirming: C.confirmingTitle,
		succeeded: attempt ? C.paidTitle : CHECKOUT_DEFAULTS.noPaymentRequiredTitle,
		failed: C.failedTitle,
		expired: C.expiredTitle,
		under_review: C.underReviewTitle,
	};
	const title = titles[step];

	const headingRef = useRef<HTMLHeadingElement>(null);
	const rootRef = useRef<HTMLDivElement>(null);
	const stepRef = useRef<HTMLDivElement>(null);
	const focusInside = useRef(false);
	const firstView = useRef(true);
	const [announcement, setAnnouncement] = useState("");
	const viewKey = `${panel}:${title}`;
	useLayoutEffect(() => {
		if (firstView.current) {
			firstView.current = false;
			return;
		}
		setAnnouncement(title);
		const active = document.activeElement;
		const lost =
			focusInside.current && (active === null || active === document.body);
		if (buyerActed.current || lost) headingRef.current?.focus();
	}, [viewKey]);
	useLayoutEffect(() => {
		const active = document.activeElement;
		if (
			(buyerActed.current || focusInside.current) &&
			(active === null || active === document.body)
		)
			headingRef.current?.focus();
	});

	const [height, setHeight] = useState<number | null>(null);
	const [animating, setAnimating] = useState(false);
	useLayoutEffect(() => {
		const element = stepRef.current;
		if (!element || typeof ResizeObserver === "undefined") return;
		let last = element.offsetHeight;
		let timer: number | undefined;
		setHeight(last);
		const observer = new ResizeObserver(() => {
			const next = element.offsetHeight;
			if (next === last) return;
			last = next;
			setHeight(next);
			setAnimating(true);
			window.clearTimeout(timer);
			timer = window.setTimeout(() => setAnimating(false), HEIGHT_SETTLE_MS);
		});
		observer.observe(element);
		return () => {
			observer.disconnect();
			window.clearTimeout(timer);
		};
	}, []);

	const bodyKey = PROGRESS_STEPS[panel] ? "progress" : panel;
	const bodyRef = useRef<HTMLDivElement>(null);
	const lastBody = useRef<{ key: string; node: HTMLElement; top: number }>(
		null,
	);
	useLayoutEffect(() => {
		const element = bodyRef.current;
		const container = stepRef.current;
		if (!element || !container) return;
		const previous = lastBody.current;
		if (previous && previous.key !== bodyKey) {
			const way = direction.current;
			element.dataset.enter = way;
			const ghost = previous.node;
			ghost.classList.add("senly-checkout__stablecoin-body--leaving");
			ghost.dataset.leave = way;
			if (
				previous.key === "connecting" &&
				(bodyKey === "ready" || bodyKey === "switching_network")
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
			window.setTimeout(() => ghost.remove(), STEP_EXIT_MS);
		}
		direction.current = "forward";
		lastBody.current = {
			key: bodyKey,
			// SAFETY: cloneNode(true) on an HTMLElement returns an HTMLElement.
			node: element.cloneNode(true) as HTMLElement,
			top: element.offsetTop,
		};
	});

	const backEvent: WalletFlowEvent | null =
		step !== "ready" &&
		step !== "switching_network" &&
		snapshot.can({ type: "BACK" })
			? { type: "BACK" }
			: null;
	const backLabel =
		step === "choosing_method" ? C.changeNetworkLabel : C.backLabel;
	const tint = network
		? stablecoinNetworkColor(network.id)
		: asset
			? stablecoinAssetColor(asset)
			: null;

	const paidTxId = attempt?.txId ?? context.txId ?? null;
	const paidRef = useRef<StablecoinReceipt | null>(null);
	paidRef.current =
		succeeded && attempt
			? {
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
				}
			: null;
	const onPaidRef = useRef(onPaid);
	onPaidRef.current = onPaid;
	useEffect(() => {
		if (succeeded) onPaidRef.current(paidRef.current);
	}, [succeeded]);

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
		noteMessage && step !== "switching_network" ? (
			<Note tone="error">{noteMessage}</Note>
		) : null;
	const delayedNote = delayed ? (
		<Note tone="warning">
			{fill(C.networkDelayedNote, { network: networkName })}
		</Note>
	) : null;
	const fallbackNote = fallback.shown ? (
		<Note tone="info">{C.linkFallbackNote}</Note>
	) : null;
	const networkLogo = network ? stablecoinNetworkLogo(network.id) : null;
	const assetLogo = stablecoinAssetLogo(asset);
	const amountCard = attempt ? (
		<AmountCard
			amount={amount}
			asset={asset}
			assetLogo={assetLogo}
			fiat={fill(C.fiatAmount, {
				currency: "USD",
				amount: fiatAmount(amount),
			})}
			countdown={reservedTime}
			countdownLabel={fill(C.reservedFor, { time: reservedTime ?? "" })}
			paused={delayed}
		/>
	) : null;

	const sharedNames = walletsSharingName(context.wallets);
	const walletRow = (entry: WalletInfo, phone: boolean) => {
		if (entry.via === "walletconnect")
			return (
				<WalletRow
					key={entry.id}
					name={phone ? C.anotherWalletLabel : C.otherWalletsLabel}
					detail={C.walletConnectLabel}
					accessibleName={phone ? C.anotherWalletName : C.otherWalletsLabel}
					icon={null}
					logo={WALLETCONNECT_LOGO}
					onSelect={(rect) => {
						chosenIcon.current = rect;
						buyer({ type: "CHOOSE_WALLET", walletId: entry.id });
					}}
				/>
			);
		const injected = entry.via === "injected";
		const shared = sharedNames.has(entry.id);
		const accessibleName = fill(
			injected ? C.installedWalletName : C.phoneWalletName,
			{ wallet: entry.name },
		);
		return (
			<WalletRow
				key={entry.id}
				name={entry.name}
				detail={
					shared
						? C.sharedNameLabel
						: injected
							? C.installedLabel
							: C.onThisPhoneLabel
				}
				detailWarning={shared}
				accessibleName={
					shared
						? fill(C.sharedNameWalletName, { wallet: accessibleName })
						: accessibleName
				}
				icon={entry.icon}
				onSelect={(rect) => {
					chosenIcon.current = rect;
					buyer({ type: "CHOOSE_WALLET", walletId: entry.id });
				}}
			/>
		);
	};

	const account = context.session ? (
		<div className="senly-checkout__stablecoin-account">
			<span
				className="senly-checkout__stablecoin-account-address"
				title={context.session.account}
				translate="no"
			>
				{shortId(context.session.account)}
			</span>
			<button
				type="button"
				className="senly-checkout__stablecoin-link"
				onClick={() => buyer({ type: "CHANGE_ASSET" })}
			>
				{C.disconnectLabel}
			</button>
		</div>
	) : null;

	let body: ReactNode;
	switch (step) {
		case "loading_options":
		case "resuming":
		case "discovering":
			body = <Spinner />;
			break;
		case "options_unavailable":
			body = (
				<>
					<Note tone="error">
						{CHECKOUT_DEFAULTS.paymentUnavailableMessage}
					</Note>
					<div className="senly-checkout__stablecoin-actions">
						<button
							type="button"
							className="senly-checkout__stablecoin-secondary"
							onClick={() => buyer({ type: "CHECK_AGAIN" })}
						>
							{C.checkAgainLabel}
						</button>
					</div>
				</>
			);
			break;
		case "reserving":
		case "choosing_asset":
			body = (
				<AssetChoice
					reservation={walletReservationPhase(snapshot)}
					id={id}
					networks={context.networks}
					note={note}
					onContinue={(choice) => {
						const contact = validateContact();
						if (!contact) return;
						buyer({ type: "CHOOSE_ASSET", ...choice, customer: contact });
					}}
				/>
			);
			break;
		case "choosing_method":
			body = (
				<>
					{amountCard}
					{note}
					<div className="senly-checkout__stablecoin-actions">
						<button
							type="button"
							className="senly-checkout__stablecoin-primary"
							onClick={() => buyer({ type: "PAY_WITH_WALLET" })}
						>
							{C.connectWalletLabel}
						</button>
						<button
							type="button"
							className="senly-checkout__stablecoin-secondary"
							onClick={() => buyer({ type: "PAY_BY_SENDING" })}
						>
							{C.payBySendingLabel}
						</button>
					</div>
				</>
			);
			break;
		case "choosing_wallet": {
			const installed = context.wallets.filter(
				(entry) => entry.via !== "walletconnect",
			);
			const others = context.wallets.filter(
				(entry) => entry.via === "walletconnect",
			);
			body = (
				<>
					<div className="senly-checkout__stablecoin-list">
						{installed.map((entry) => walletRow(entry, false))}
						{others.map((entry) => walletRow(entry, false))}
					</div>
					{note}
					<div className="senly-checkout__stablecoin-footer">
						<button
							type="button"
							className="senly-checkout__stablecoin-link"
							onClick={() => buyer({ type: "PAY_BY_SENDING" })}
						>
							{C.noWalletLinkLabel}
						</button>
					</div>
				</>
			);
			break;
		}
		case "phone_list": {
			const links =
				typeof window !== "undefined"
					? (context.client?.deepLinks?.({ url: window.location.href }) ?? [])
					: [];
			const uri =
				attempt?.paymentUri && network?.paymentUriVerified
					? isOpenableHref(attempt.paymentUri)
						? attempt.paymentUri
						: null
					: null;
			const local = context.wallets.filter(
				(entry) => entry.via !== "walletconnect",
			);
			const remote = context.wallets.filter(
				(entry) => entry.via === "walletconnect",
			);
			body = (
				<>
					{amountCard}
					<div className="senly-checkout__stablecoin-list">
						{local.map((entry) => walletRow(entry, true))}
						{links.flatMap((link) => {
							const href = link.href;
							if (!isOpenableHref(href)) return [];
							return [
								<WalletRow
									key={`link-${link.walletId}`}
									name={fill(C.openInWalletLabel, { wallet: link.name })}
									accessibleName={fill(C.openInWalletName, {
										wallet: link.name,
									})}
									icon={null}
									href={href}
									onSelect={() => fallback.opened(href)}
								/>,
							];
						})}
						{uri ? (
							<WalletRow
								name={C.sendFromPhoneWalletLabel}
								accessibleName={C.sendFromPhoneWalletLabel}
								icon={null}
								href={uri}
								onSelect={() => fallback.opened(uri)}
							/>
						) : null}
						{remote.map((entry) => walletRow(entry, true))}
						<WalletRow
							name={C.copyAmountAndAddressLabel}
							accessibleName={C.copyAmountAndAddressLabel}
							icon={null}
							onSelect={() => buyer({ type: "PAY_BY_SENDING" })}
						/>
						<WalletRow
							name={C.payFromAnotherDeviceLabel}
							accessibleName={C.payFromAnotherDeviceLabel}
							icon={null}
							onSelect={() => buyer({ type: "SHOW_QR" })}
						/>
					</div>
					{fallbackNote}
					{note}
				</>
			);
			break;
		}
		case "no_wallet":
			body = (
				<>
					<p className="senly-checkout__stablecoin-text">
						{stepCopy.noWalletBody}
					</p>
					<div className="senly-checkout__stablecoin-actions">
						<button
							type="button"
							className="senly-checkout__stablecoin-primary"
							onClick={() => buyer({ type: "PAY_BY_SENDING" })}
						>
							{C.payBySendingLabel}
						</button>
						<button
							type="button"
							className="senly-checkout__stablecoin-secondary"
							onClick={() => buyer({ type: "CHECK_AGAIN" })}
						>
							{C.checkAgainLabel}
						</button>
					</div>
				</>
			);
			break;
		case "connecting": {
			const copyId = `${id}-connection-link`;
			if (walletConnecting && pairing && handheld) {
				const other = isOpenableHref(pairing.uri) ? pairing.uri : null;
				body = (
					<>
						<div className="senly-checkout__stablecoin-list">
							{pairing.links.flatMap((link) => {
								const href = link.href;
								if (!isOpenableHref(href)) return [];
								return [
									<WalletRow
										key={link.walletId}
										name={fill(C.openWalletLabel, { wallet: link.name })}
										accessibleName={fill(C.openWalletLabel, {
											wallet: link.name,
										})}
										icon={null}
										href={href}
										onSelect={() => fallback.opened(href)}
									/>,
								];
							})}
							{other ? (
								<WalletRow
									name={C.otherWalletLabel}
									accessibleName={C.otherWalletLabel}
									icon={null}
									logo={WALLETCONNECT_LOGO}
									href={other}
									onSelect={() => fallback.opened(other)}
								/>
							) : null}
						</div>
						<CopyButton
							value={pairing.uri}
							label={C.copyConnectionLinkLabel}
							copiedLabel={C.connectionLinkCopiedMessage}
							variant="block"
						/>
						{fallbackNote}
					</>
				);
			} else if (walletConnecting && pairing) {
				body = (
					<>
						<QrCode
							value={pairing.uri}
							mark={WALLETCONNECT_LOGO}
							label={C.pairingQrName}
							describedBy={copyId}
						/>
						<p className="senly-checkout__stablecoin-text">
							{stepCopy.pairBody}
						</p>
						<p className="senly-checkout__stablecoin-divider">
							<span>{C.orLabel}</span>
						</p>
						<CopyButton
							id={copyId}
							value={pairing.uri}
							label={C.copyConnectionLinkLabel}
							copiedLabel={C.connectionLinkCopiedMessage}
							variant="block"
						/>
					</>
				);
			} else {
				body = (
					<>
						<ConnectingRing
							icon={walletConnecting ? null : (wallet?.icon ?? null)}
							logo={walletConnecting ? WALLETCONNECT_LOGO : null}
							name={walletName}
							from={chosenIcon.current}
						/>
						<p className="senly-checkout__stablecoin-text">
							{fill(stepCopy.connectBody, { wallet: walletName })}
						</p>
					</>
				);
			}
			break;
		}
		case "switching_network": {
			const waiting = snapshot.matches({ switching_network: "waiting" });
			body = (
				<>
					{account}
					<ConnectingRing
						icon={walletConnecting ? null : (wallet?.icon ?? null)}
						logo={walletConnecting ? WALLETCONNECT_LOGO : networkLogo}
						name={walletName}
					/>
					<p className="senly-checkout__stablecoin-text">
						{fill(
							context.note === "switch_unavailable"
								? stepCopy.switchUnavailableBody
								: stepCopy.switchBody,
							{ wallet: walletName, network: networkName },
						)}
					</p>
					{waiting ? (
						<div className="senly-checkout__stablecoin-actions">
							<button
								type="button"
								className="senly-checkout__stablecoin-secondary"
								onClick={() => buyer({ type: "CHECK_AGAIN" })}
							>
								{C.checkAgainLabel}
							</button>
						</div>
					) : null}
				</>
			);
			break;
		}
		case "ready":
			body = (
				<>
					{account}
					<dl className="senly-checkout__stablecoin-rows">
						<div className="senly-checkout__stablecoin-row">
							<dt>{C.amountLabel}</dt>
							<dd>
								<span
									className="senly-checkout__stablecoin-value"
									translate="no"
								>
									{fill(C.tokenAmount, { amount, asset })}
								</span>
							</dd>
						</div>
						<div className="senly-checkout__stablecoin-row">
							<dt>{C.networkLabel}</dt>
							<dd>
								{networkLogo ? <LogoMark logo={networkLogo} size={16} /> : null}
								<span className="senly-checkout__stablecoin-value">
									{networkName}
								</span>
							</dd>
						</div>
						{attempt ? (
							<div className="senly-checkout__stablecoin-row">
								<dt>{C.toLabel}</dt>
								<dd>
									<AddressText address={attempt.address} short />
								</dd>
							</div>
						) : null}
					</dl>
					<p className="senly-checkout__stablecoin-fee">
						{fill(C.reviewFeeNote, { fee_asset: network?.feeAsset ?? "" })}
					</p>
					{warning ? (
						<Alert
							variant="warning"
							data-surface="subtle"
							className="senly-checkout__shortfall"
						>
							<svg
								aria-hidden="true"
								viewBox="0 0 16 16"
								fill="none"
								stroke="currentColor"
								strokeWidth="1.5"
								strokeLinecap="round"
								strokeLinejoin="round"
							>
								<path d="M7.13 2.5a1 1 0 0 1 1.74 0l5.5 9.5a1 1 0 0 1-.87 1.5H2.5a1 1 0 0 1-.87-1.5zM8 6.25v3M8 11.25h.01" />
							</svg>
							<AlertTitle>{warning.title}</AlertTitle>
							<AlertDescription>
								<span>{warning.body}</span>
								{warning.link ? (
									<div className="senly-checkout__funding-action">
										<a
											className={buttonVariants({
												variant: "outline",
												size: "sm",
												class: "senly-checkout__funding-link",
											})}
											href={warning.link.href}
											target="_blank"
											rel="noopener noreferrer"
											referrerPolicy="no-referrer"
											aria-label={fill(C.fundingLinkLabel, {
												host: warning.link.hostname,
											})}
										>
											{C.fundingAction}
											<svg
												width="16"
												height="16"
												aria-hidden="true"
												viewBox="0 0 16 16"
												fill="none"
												stroke="currentColor"
												strokeWidth="1.5"
												strokeLinecap="round"
												strokeLinejoin="round"
											>
												<path d="M4 12 12 4M5 4h7v7" />
											</svg>
										</a>
										<bdi translate="no">{warning.link.hostname}</bdi>
									</div>
								) : null}
							</AlertDescription>
						</Alert>
					) : review.hideNotice ? null : (
						note
					)}
					<div className="senly-checkout__stablecoin-actions">
						<button
							type="button"
							className="senly-checkout__stablecoin-primary"
							onClick={() => buyer({ type: "CONFIRM_PAY" })}
						>
							{fill(review.payLabel, { amount, asset })}
						</button>
					</div>
				</>
			);
			break;
		case "awaiting_signature": {
			const address = attempt ? splitAddress(attempt.address) : null;
			const appLink =
				handheld && context.appLink && isOpenableHref(context.appLink)
					? context.appLink
					: null;
			body = (
				<>
					<ConnectingRing
						icon={walletConnecting ? null : (wallet?.icon ?? null)}
						logo={walletConnecting ? WALLETCONNECT_LOGO : null}
						name={walletName}
					/>
					<p className="senly-checkout__stablecoin-text">
						{fill(stepCopy.approveBody, {
							wallet: walletName,
							amount,
							asset,
							first6: address?.start ?? "",
							last6: address?.end ?? "",
						})}
					</p>
					{appLink ? (
						<div className="senly-checkout__stablecoin-actions">
							<a
								className="senly-checkout__stablecoin-secondary"
								href={appLink}
								onClick={() => fallback.opened(appLink)}
							>
								{fill(C.openWalletLabel, { wallet: walletName })}
							</a>
						</div>
					) : null}
					{fallbackNote}
				</>
			);
			break;
		}
		case "submitted": {
			const known = (attempt?.txId ?? context.txId ?? null) !== null;
			body = (
				<>
					<ProgressTrack
						stage={known ? "sent" : null}
						labels={TRACK_LABELS}
						name={C.progressName}
					/>
					<p className="senly-checkout__stablecoin-text">
						{known
							? fill(C.sentBody, { network: networkName })
							: fill(C.sentUnknownBody, { network: networkName })}
					</p>
					{delayedNote}
				</>
			);
			break;
		}
		case "showing_instructions":
			body = attempt ? (
				<SendStep
					id={id}
					attempt={attempt}
					amount={amount}
					asset={asset}
					networkName={networkName}
					networkLogo={networkLogo}
					feeNote={network ? stablecoinSendFeeNote(network, asset) : null}
					paymentUriVerified={network?.paymentUriVerified === true}
					qrShown={context.qrShown}
					amountCard={amountCard}
					notes={
						<>
							{delayedNote}
							{note}
						</>
					}
					onShowQr={() => buyer({ type: "SHOW_QR" })}
					onReport={(txId) => buyer({ type: "REPORT_TRANSACTION", txId })}
				/>
			) : (
				<Spinner />
			);
			break;
		case "detected":
		case "confirming":
			body = (
				<>
					<ProgressTrack
						stage="seen"
						labels={TRACK_LABELS}
						name={C.progressName}
					/>
					{delayedNote}
				</>
			);
			break;
		case "succeeded":
			body = <Spinner />;
			break;
		case "expired":
		case "failed":
			body = (
				<>
					<Status tone="error">
						{step === "expired" ? C.expiredBody : C.failedBody}
					</Status>
					<div className="senly-checkout__stablecoin-actions">
						<button
							type="button"
							className="senly-checkout__stablecoin-primary"
							onClick={() => buyer({ type: "CHANGE_ASSET" })}
						>
							{step === "expired" ? C.startAgainLabel : C.tryAgainLabel}
						</button>
					</div>
				</>
			);
			break;
		case "under_review":
			body = <Status tone="neutral">{C.underReviewBody}</Status>;
			break;
	}

	return (
		<div
			ref={rootRef}
			className="senly-checkout__stablecoin"
			data-step={step}
			data-animating={animating ? "" : undefined}
			aria-busy={LOADING_STEPS[step] || undefined}
			style={{
				...tintStyle(tint),
				...(height === null ? undefined : { height }),
			}}
			onFocus={() => {
				focusInside.current = true;
			}}
			onBlur={(event) => {
				const next = event.relatedTarget;
				if (next instanceof Node && !event.currentTarget.contains(next))
					focusInside.current = false;
			}}
		>
			<div ref={stepRef} className="senly-checkout__stablecoin-step">
				<StepHeader
					title={title}
					backLabel={backLabel}
					titleRef={headingRef}
					onBack={backEvent ? () => buyer(backEvent) : undefined}
				/>
				<div
					key={bodyKey}
					ref={bodyRef}
					className="senly-checkout__stablecoin-body"
				>
					{body}
				</div>
			</div>
			<p className="senly-checkout__sr-only" role="status" aria-live="polite">
				{announcement}
			</p>
		</div>
	);
}

const TRACK_LABELS = {
	sent: C.sentStopLabel,
	seen: C.seenStopLabel,
	final: C.finalStopLabel,
};

type AssetChoiceProps = {
	reservation: ReservationPhase;
	id: string;
	networks: readonly StablecoinNetworkOption[];
	note: ReactNode;
	onContinue: (choice: { network: string; asset: string }) => void;
};

function AssetChoice({
	id,
	networks,
	note,
	onContinue,
	reservation,
}: AssetChoiceProps) {
	const tokens = [
		...new Set(
			networks.flatMap((entry) => entry.assets.map((item) => item.symbol)),
		),
	];
	const [token, setToken] = useState(tokens[0] ?? "");
	const offered = networks.filter((entry) =>
		entry.assets.some((item) => item.symbol === token),
	);
	const [networkId, setNetworkId] = useState(offered[0]?.id ?? "");
	const chosen = offered.find((entry) => entry.id === networkId) ?? offered[0];
	return (
		<>
			<fieldset
				disabled={reservation !== null}
				className="senly-checkout__stablecoin-fieldset"
			>
				<legend className="senly-checkout__label">{C.tokenLabel}</legend>
				<div className="senly-checkout__stablecoin-choices">
					{tokens.map((symbol) => {
						const logo = stablecoinAssetLogo(symbol);
						return (
							<label
								key={symbol}
								className="senly-checkout__stablecoin-choice"
								data-selected={symbol === token ? "" : undefined}
								style={tintStyle(stablecoinAssetColor(symbol))}
							>
								<input
									type="radio"
									className="senly-checkout__stablecoin-choice-radio"
									name={`${id}-token`}
									value={symbol}
									checked={symbol === token}
									onChange={() => setToken(symbol)}
								/>
								{logo ? (
									<span className="senly-checkout__stablecoin-choice-logo">
										<LogoMark logo={logo} size={20} />
									</span>
								) : null}
								<span
									className="senly-checkout__stablecoin-choice-label"
									title={symbol}
								>
									{symbol}
								</span>
							</label>
						);
					})}
				</div>
			</fieldset>
			<fieldset
				disabled={reservation !== null}
				className="senly-checkout__stablecoin-fieldset"
			>
				<legend className="senly-checkout__label">{C.networkLabel}</legend>
				<div className="senly-checkout__stablecoin-choices">
					{offered.map((entry) => {
						const logo = stablecoinNetworkLogo(entry.id);
						return (
							<label
								key={entry.id}
								className="senly-checkout__stablecoin-choice"
								data-selected={entry.id === chosen?.id ? "" : undefined}
								style={tintStyle(stablecoinNetworkColor(entry.id))}
							>
								<input
									type="radio"
									className="senly-checkout__stablecoin-choice-radio"
									name={`${id}-network`}
									value={entry.id}
									checked={entry.id === chosen?.id}
									onChange={() => setNetworkId(entry.id)}
								/>
								{logo ? (
									<span className="senly-checkout__stablecoin-choice-logo">
										<LogoMark logo={logo} size={20} />
									</span>
								) : null}
								<span
									className="senly-checkout__stablecoin-choice-label"
									title={entry.name}
								>
									{entry.name}
								</span>
							</label>
						);
					})}
				</div>
			</fieldset>
			{chosen ? (
				<p className="senly-checkout__stablecoin-fee">
					{stablecoinFeeNote(chosen, token)}
				</p>
			) : null}
			{note}
			<div className="senly-checkout__stablecoin-actions">
				<Button
					className="senly-checkout__stablecoin-primary senly-checkout__reserve"
					disabled={!chosen || reservation !== null}
					focusableWhenDisabled={reservation !== null}
					pending={reservation === "pending"}
					onClick={() => {
						if (chosen) onContinue({ network: chosen.id, asset: token });
					}}
				>
					{reservation === "pending" ? C.reservingLabel : C.continueLabel}
				</Button>
			</div>
		</>
	);
}

type SendStepProps = {
	id: string;
	attempt: StablecoinAttemptView;
	amount: string;
	asset: string;
	networkName: string;
	networkLogo: NetworkLogo | null;
	paymentUriVerified: boolean;
	qrShown: boolean;
	feeNote: string | null;
	amountCard: ReactNode;
	notes: ReactNode;
	onShowQr: () => void;
	onReport: (txId: string) => void;
};

function SendStep({
	id,
	attempt,
	amount,
	asset,
	networkName,
	networkLogo,
	paymentUriVerified,
	qrShown,
	feeNote,
	amountCard,
	notes,
	onShowQr,
	onReport,
}: SendStepProps) {
	const [reporting, setReporting] = useState(false);
	const [txId, setTxId] = useState("");
	const inputRef = useRef<HTMLInputElement>(null);
	const toggleRef = useRef<HTMLButtonElement>(null);
	const returnFocus = useRef(false);
	useEffect(() => {
		if (reporting) inputRef.current?.focus();
		else if (returnFocus.current) {
			returnFocus.current = false;
			toggleRef.current?.focus();
		}
	}, [reporting]);
	const inputId = `${id}-txid`;
	const qrValue =
		paymentUriVerified && attempt.paymentUri
			? attempt.paymentUri
			: attempt.address;
	const submit = () => {
		if (!txId.trim()) return;
		onReport(txId);
		setTxId("");
		returnFocus.current = true;
		setReporting(false);
	};
	return (
		<>
			{amountCard}
			{qrShown ? (
				<>
					<QrCode
						value={qrValue}
						mark={networkLogo}
						label={fill(C.sendQrName, { network: networkName })}
					/>
					<p className="senly-checkout__stablecoin-divider">
						<span>{C.orLabel}</span>
					</p>
				</>
			) : (
				<div className="senly-checkout__stablecoin-actions">
					<button
						type="button"
						className="senly-checkout__stablecoin-secondary"
						onClick={onShowQr}
					>
						{C.payFromAnotherDeviceLabel}
					</button>
				</div>
			)}
			<dl className="senly-checkout__stablecoin-rows">
				<div className="senly-checkout__stablecoin-row">
					<dt>{C.amountLabel}</dt>
					<dd>
						<span className="senly-checkout__stablecoin-value" translate="no">
							{amount}
						</span>
						<CopyButton
							value={amount}
							label={C.copyLabel}
							copiedLabel={C.amountCopiedMessage}
							accessibleName={C.copyAmountName}
							variant="icon"
						/>
					</dd>
				</div>
				<div className="senly-checkout__stablecoin-row">
					<dt>{C.addressLabel}</dt>
					<dd>
						<AddressText address={attempt.address} short />
						<CopyButton
							value={attempt.address}
							label={C.copyLabel}
							copiedLabel={C.addressCopiedMessage}
							accessibleName={C.copyAddressName}
							variant="icon"
						/>
					</dd>
				</div>
				<div className="senly-checkout__stablecoin-row">
					<dt>{C.networkLabel}</dt>
					<dd>
						{networkLogo ? <LogoMark logo={networkLogo} size={16} /> : null}
						<span className="senly-checkout__stablecoin-value">
							{networkName}
						</span>
						<CopyButton
							value={networkName}
							label={C.copyLabel}
							copiedLabel={C.copiedLabel}
							accessibleName={`${C.copyLabel} ${C.networkLabel.toLowerCase()}`}
							variant="icon"
						/>
					</dd>
				</div>
			</dl>
			{feeNote ? (
				<p className="senly-checkout__stablecoin-fee">{feeNote}</p>
			) : null}
			<p className="senly-checkout__stablecoin-address-block">
				<AddressText address={attempt.address} />
			</p>
			<Note tone="warning">{C.lookAlikeWarning}</Note>
			{attempt.stage === "partially_paid" ? (
				<Note tone="info">{fill(C.remainingNote, { amount, asset })}</Note>
			) : null}
			{notes}
			{reporting ? (
				<div className="senly-checkout__stablecoin-txid">
					<label htmlFor={inputId} className="senly-checkout__label">
						{C.transactionIdLabel}
					</label>
					<div className="senly-checkout__stablecoin-txid-field">
						<input
							ref={inputRef}
							id={inputId}
							className="senly-checkout__input"
							value={txId}
							autoComplete="off"
							spellCheck={false}
							translate="no"
							onChange={(event) => setTxId(event.target.value)}
							onKeyDown={(event) => {
								if (event.key !== "Enter") return;
								event.preventDefault();
								submit();
							}}
						/>
						<button
							type="button"
							className="senly-checkout__stablecoin-secondary"
							onClick={submit}
						>
							{C.transactionIdSubmitLabel}
						</button>
					</div>
				</div>
			) : (
				<button
					ref={toggleRef}
					type="button"
					className="senly-checkout__stablecoin-link"
					aria-expanded={false}
					onClick={() => setReporting(true)}
				>
					{C.transactionIdLabel}
				</button>
			)}
		</>
	);
}

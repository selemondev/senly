import {
	CHECKOUT_DEFAULTS,
	type CheckoutClient,
	explorerTxUrl,
	fill,
	formatCountdown,
	formatTokenAmount,
	type NetworkLogo,
	readEnvironment,
	soleInjectedWallet,
	splitAddress,
	STABLECOIN_CHECKOUT_DEFAULTS,
	type StablecoinAttemptView,
	type StablecoinFamilyClient,
	type StablecoinNetworkOption,
	stablecoinAssetLogo,
	stablecoinNetworkLogo,
	WALLETCONNECT_LOGO,
	type WalletFlowEvent,
	type WalletFlowNote,
	type WalletFlowStep,
	type WalletInfo,
	walletFlowMachine,
	walletFlowState,
	walletFlowStep,
} from "@senly/billing-core";
import {
	type ReactNode,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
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

export type StablecoinPaymentProps = {
	client: CheckoutClient;
	wallets: readonly StablecoinFamilyClient[];
	validateContact: () => boolean;
	onLockChange: (locked: boolean) => void;
	onContinue?: () => void;
	continueLabel: ReactNode;
};

function idempotencyKey(): string {
	return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
}

function fiatAmount(tokenAmount: string): string {
	const [whole, fraction = ""] = tokenAmount.split(".");
	return `${whole}.${fraction.padEnd(2, "0").slice(0, 2)}`;
}

function openableHref(href: string): string | null {
	return /^\s*(javascript|data|vbscript|file):/i.test(href) ? null : href;
}

function useReservedTime(
	attempt: StablecoinAttemptView | null,
	paused: boolean,
): string | null {
	const [now, setNow] = useState(() => Date.now());
	const skew = useMemo(
		() => (attempt ? Date.parse(attempt.serverTime) - Date.now() : 0),
		[attempt?.id, attempt?.serverTime],
	);
	useEffect(() => {
		if (!attempt || paused) return;
		setNow(Date.now());
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, [attempt, paused]);
	if (!attempt) return null;
	return formatCountdown(Date.parse(attempt.expiresAt) - (now + skew));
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
	const opened = (href: string) => {
		if (/^https?:/i.test(href)) return;
		window.clearTimeout(timer.current);
		timer.current = window.setTimeout(() => {
			if (document.visibilityState === "visible") setShown(true);
		}, APP_LINK_FALLBACK_MS);
	};
	return { shown, opened };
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
	validateContact,
	onLockChange,
	onContinue,
	continueLabel,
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
		};
	});
	const snapshotRef = useRef(snapshot);
	snapshotRef.current = snapshot;

	const buyerActed = useRef(false);
	const buyerStarted = useRef(false);
	const resumed = useRef(false);
	const buyer = (event: WalletFlowEvent) => {
		buyerStarted.current = true;
		buyerActed.current = true;
		send(event);
		window.setTimeout(() => {
			buyerActed.current = false;
		}, 0);
	};

	useEffect(() => client.pollAttempt(), [client]);

	const polledAttempt = clientSnapshot.attempt;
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

	const step = walletFlowStep(snapshot);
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
	const reservedTime = useReservedTime(attempt, delayed);
	const fallback = useAppLinkFallback();

	useEffect(() => {
		onLockChange(LOCKED_STEPS[step] === true);
	}, [step, onLockChange]);
	useEffect(() => () => onLockChange(false), [onLockChange]);

	const payTitle = fill(C.payTitle, { amount, asset });
	const titles: Record<WalletFlowStep, string> = {
		loading_options: C.chooseAssetTitle,
		options_unavailable: C.chooseAssetTitle,
		resuming: C.chooseAssetTitle,
		choosing_asset: C.chooseAssetTitle,
		reserving: C.reservingLabel,
		choosing_method: payTitle,
		discovering: handheld ? payTitle : C.walletListTitle,
		choosing_wallet: C.walletListTitle,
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
		submitted: C.sentTitle,
		showing_instructions: fill(C.sendTitle, { amount, asset }),
		detected: C.transferSeenTitle,
		confirming: C.confirmingTitle,
		succeeded: C.paidTitle,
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
	const viewKey = `${step}:${title}`;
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

	const backEvent: WalletFlowEvent | null = snapshot.can({ type: "BACK" })
		? { type: "BACK" }
		: step === "switching_network" || step === "ready"
			? { type: "CHANGE_ASSET" }
			: null;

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
				currency: clientSnapshot.currency ?? "USD",
				amount: fiatAmount(amount),
			})}
			countdown={reservedTime}
			countdownLabel={fill(C.reservedFor, { time: reservedTime ?? "" })}
			paused={delayed}
		/>
	) : null;

	const walletRow = (entry: WalletInfo, phone: boolean) => {
		if (entry.via === "walletconnect")
			return (
				<WalletRow
					key={entry.id}
					name={phone ? C.anotherWalletLabel : C.walletOnPhoneLabel}
					detail={C.walletConnectLabel}
					accessibleName={phone ? C.anotherWalletName : C.walletOnPhoneName}
					icon={null}
					logo={WALLETCONNECT_LOGO}
					onSelect={() => buyer({ type: "CHOOSE_WALLET", walletId: entry.id })}
				/>
			);
		const injected = entry.via === "injected";
		return (
			<WalletRow
				key={entry.id}
				name={entry.name}
				detail={injected ? C.installedLabel : C.onThisPhoneLabel}
				accessibleName={fill(
					injected ? C.installedWalletName : C.phoneWalletName,
					{ wallet: entry.name },
				)}
				icon={entry.icon}
				onSelect={() => buyer({ type: "CHOOSE_WALLET", walletId: entry.id })}
			/>
		);
	};

	let body: ReactNode;
	switch (step) {
		case "loading_options":
		case "resuming":
		case "reserving":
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
		case "choosing_asset":
			body = (
				<AssetChoice
					id={id}
					networks={context.networks}
					note={note}
					onContinue={(choice) => {
						if (!validateContact()) return;
						buyer({ type: "CHOOSE_ASSET", ...choice });
					}}
				/>
			);
			break;
		case "choosing_method": {
			const sole = soleInjectedWallet(context.wallets);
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
							{sole?.icon?.startsWith("data:image/") ? (
								<img src={sole.icon} alt="" width={20} height={20} />
							) : null}
							{sole
								? fill(C.payWithNamedWalletLabel, { wallet: sole.name })
								: C.payWithWalletLabel}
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
		}
		case "choosing_wallet":
			body = (
				<>
					<div className="senly-checkout__stablecoin-list">
						{context.wallets.map((entry) => walletRow(entry, false))}
					</div>
					{note}
					<p className="senly-checkout__stablecoin-note" data-tone="info">
						{C.walletListFooter}
					</p>
				</>
			);
			break;
		case "phone_list": {
			const links =
				typeof window !== "undefined"
					? (context.client?.deepLinks?.({ url: window.location.href }) ?? [])
					: [];
			const uri =
				attempt?.paymentUri && network?.paymentUriVerified
					? openableHref(attempt.paymentUri)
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
							const href = openableHref(link.href);
							if (href === null) return [];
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
				const other = openableHref(pairing.uri);
				body = (
					<>
						<div className="senly-checkout__stablecoin-list">
							{pairing.links.flatMap((link) => {
								const href = openableHref(link.href);
								if (href === null) return [];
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
									<AddressText address={attempt.address} />
								</dd>
							</div>
						) : null}
						{context.session ? (
							<div className="senly-checkout__stablecoin-row">
								<dt>{C.fromLabel}</dt>
								<dd>
									<AddressText address={context.session.account} />
								</dd>
							</div>
						) : null}
					</dl>
					<Note tone="info">
						{fill(C.reviewFeeNote, { fee_asset: network?.feeAsset ?? "" })}
					</Note>
					{note}
					<div className="senly-checkout__stablecoin-actions">
						<button
							type="button"
							className="senly-checkout__stablecoin-primary"
							onClick={() => buyer({ type: "CONFIRM_PAY" })}
						>
							{walletConnecting
								? C.payWithWalletLabel
								: fill(C.payWithNamedWalletLabel, { wallet: walletName })}
						</button>
					</div>
				</>
			);
			break;
		case "awaiting_signature": {
			const address = attempt ? splitAddress(attempt.address) : null;
			const appLink =
				handheld && context.appLink ? openableHref(context.appLink) : null;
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
		case "submitted":
			body = (
				<>
					<ProgressTrack stage="sent" labels={TRACK_LABELS} />
					<p className="senly-checkout__stablecoin-text">
						{fill(C.sentBody, { network: networkName })}
					</p>
					{delayedNote}
				</>
			);
			break;
		case "showing_instructions":
			body = attempt ? (
				<SendStep
					id={id}
					attempt={attempt}
					amount={amount}
					asset={asset}
					networkName={networkName}
					networkLogo={networkLogo}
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
					<ProgressTrack stage="seen" labels={TRACK_LABELS} />
					{delayedNote}
				</>
			);
			break;
		case "succeeded": {
			const txId = attempt?.txId ?? context.txId;
			const explorer =
				network && txId ? explorerTxUrl(network.explorerTxUrl, txId) : null;
			const paid = attempt
				? formatTokenAmount(attempt.amount, attempt.decimals)
				: amount;
			body = (
				<>
					<Status tone="success">
						{fill(C.tokenAmount, { amount: paid, asset })}
					</Status>
					<ProgressTrack stage="final" labels={TRACK_LABELS} />
					<dl className="senly-checkout__stablecoin-rows">
						<div className="senly-checkout__stablecoin-row">
							<dt>{C.networkLabel}</dt>
							<dd>
								{networkLogo ? <LogoMark logo={networkLogo} size={16} /> : null}
								<span className="senly-checkout__stablecoin-value">
									{networkName}
								</span>
							</dd>
						</div>
					</dl>
					<div className="senly-checkout__stablecoin-actions">
						{onContinue ? (
							<button
								type="button"
								className="senly-checkout__stablecoin-primary"
								onClick={onContinue}
							>
								{continueLabel}
							</button>
						) : null}
						{explorer && network ? (
							<a
								className="senly-checkout__stablecoin-secondary"
								href={explorer}
								target="_blank"
								rel="noopener noreferrer"
							>
								{fill(C.viewOnExplorerLabel, {
									explorer: network.explorerName,
								})}
							</a>
						) : null}
					</div>
				</>
			);
			break;
		}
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
			style={height === null ? undefined : { height }}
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
					backLabel={C.backLabel}
					titleRef={headingRef}
					onBack={backEvent ? () => buyer(backEvent) : undefined}
				/>
				<div key={step} className="senly-checkout__stablecoin-body">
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
	id: string;
	networks: readonly StablecoinNetworkOption[];
	note: ReactNode;
	onContinue: (choice: { network: string; asset: string }) => void;
};

function AssetChoice({ id, networks, note, onContinue }: AssetChoiceProps) {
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
			<fieldset className="senly-checkout__stablecoin-fieldset">
				<legend className="senly-checkout__label">{C.tokenLabel}</legend>
				<div className="senly-checkout__stablecoin-choices">
					{tokens.map((symbol) => {
						const logo = stablecoinAssetLogo(symbol);
						return (
							<label
								key={symbol}
								className="senly-checkout__stablecoin-choice"
								data-selected={symbol === token ? "" : undefined}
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
								<span className="senly-checkout__stablecoin-choice-label">
									{symbol}
								</span>
							</label>
						);
					})}
				</div>
			</fieldset>
			<fieldset className="senly-checkout__stablecoin-fieldset">
				<legend className="senly-checkout__label">{C.networkLabel}</legend>
				<div className="senly-checkout__stablecoin-choices">
					{offered.map((entry) => {
						const logo = stablecoinNetworkLogo(entry.id);
						return (
							<label
								key={entry.id}
								className="senly-checkout__stablecoin-choice"
								data-selected={entry.id === chosen?.id ? "" : undefined}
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
								<span className="senly-checkout__stablecoin-choice-label">
									{entry.name}
								</span>
							</label>
						);
					})}
				</div>
			</fieldset>
			{chosen ? (
				<Note tone="info">
					{fill(C.networkFeeNote, { fee_asset: chosen.feeAsset })}
				</Note>
			) : null}
			{note}
			<div className="senly-checkout__stablecoin-actions">
				<button
					type="button"
					className="senly-checkout__stablecoin-primary"
					disabled={!chosen}
					onClick={() => {
						if (chosen) onContinue({ network: chosen.id, asset: token });
					}}
				>
					{C.continueLabel}
				</button>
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
	amountCard,
	notes,
	onShowQr,
	onReport,
}: SendStepProps) {
	const [reporting, setReporting] = useState(false);
	const [txId, setTxId] = useState("");
	const inputId = `${id}-txid`;
	const qrValue =
		paymentUriVerified && attempt.paymentUri
			? attempt.paymentUri
			: attempt.address;
	const submit = () => {
		if (!txId.trim()) return;
		onReport(txId);
		setTxId("");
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
						<AddressText address={attempt.address} />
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

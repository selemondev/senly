import {
	and,
	assign,
	enqueueActions,
	fromCallback,
	fromPromise,
	not,
	type SnapshotFrom,
	setup,
	stateIn,
} from "xstate";

import {
	type CheckoutPayInput,
	type CheckoutTransport,
	isAbortError,
	type StablecoinAssetOption,
	type StablecoinAttemptStage,
	type StablecoinAttemptView,
	type StablecoinNetworkOption,
} from "./checkout-client";
import {
	isWalletConnectorError,
	WALLET_DISCOVERY_WINDOW_MS,
	type StablecoinFamilyClient,
	type WalletConnectInput,
	type WalletConnector,
	type WalletConnectorErrorCode,
	type WalletInfo,
	type WalletPairing,
	type WalletSendInput,
	type WalletSendResult,
	type WalletSession,
	type WalletWatchEvent,
} from "./wallet";
import {
	listWallets,
	resolveStablecoinFamilies,
	walletConnectInput,
	walletNetwork,
} from "./wallet-resolve";

export const WALLET_DETECTED_MIN_MS = 1200;

/** `handheld` comes from `readEnvironment()`, read once before the flow starts. */
export type WalletFlowInput = {
	transport: CheckoutTransport;
	networks: readonly StablecoinNetworkOption[];
	families: readonly StablecoinFamilyClient[];
	handheld: boolean;
	createIdempotencyKey: () => string;
	customer: CheckoutPayInput["customer"];
};

/** The inline note a step shows after a wallet or transport refusal. */
export type WalletFlowNote =
	| "reserve_failed"
	| "connection_declined"
	| "connection_failed"
	| "switch_unavailable"
	| "transfer_declined"
	| "send_failed"
	| "insufficient_fee_funds"
	| "insufficient_funds"
	| null;

export type WalletFlowPath = "wallet" | "manual";

export type WalletFlowContext = {
	transport: CheckoutTransport;
	customer: CheckoutPayInput["customer"];
	families: readonly StablecoinFamilyClient[];
	createIdempotencyKey: () => string;
	handheld: boolean;
	networks: readonly StablecoinNetworkOption[];
	network: StablecoinNetworkOption | null;
	asset: StablecoinAssetOption | null;
	client: StablecoinFamilyClient | null;
	/** True when an app client exists for the chosen network's family. */
	walletPath: boolean;
	path: WalletFlowPath | null;
	idempotencyKey: string | null;
	idempotencySelection: string | null;
	retryingReservation: boolean;
	attempt: StablecoinAttemptView | null;
	attemptDeadline: number | null;
	wallets: readonly WalletInfo[];
	discoverySettled: boolean;
	wallet: WalletInfo | null;
	session: WalletSession | null;
	sendingAccount: string | null;
	pairing: WalletPairing | null;
	appLink: string | null;
	txId: string | null;
	note: WalletFlowNote;
	qrShown: boolean;
};

/** Events the stablecoin views send; `ATTEMPT_VIEW` forwards each attempt view the checkout client polls. */
export type WalletFlowEvent =
	| {
			type: "CHOOSE_ASSET";
			network: string;
			asset: string;
			customer?: CheckoutPayInput["customer"];
	  }
	| { type: "PAY_WITH_WALLET" }
	| { type: "PAY_BY_SENDING" }
	| { type: "CHOOSE_WALLET"; walletId: string }
	| { type: "CHECK_AGAIN" }
	| { type: "CHANGE_ASSET" }
	| { type: "BACK" }
	| { type: "CONFIRM_PAY" }
	| { type: "REPORT_TRANSACTION"; txId: string }
	| { type: "ATTEMPT_VIEW"; view: StablecoinAttemptView }
	| { type: "SHOW_QR" }
	| { type: "RESUME" };

export const WALLET_FLOW_EVENT_TYPES = [
	"CHOOSE_ASSET",
	"PAY_WITH_WALLET",
	"PAY_BY_SENDING",
	"CHOOSE_WALLET",
	"CHECK_AGAIN",
	"CHANGE_ASSET",
	"BACK",
	"CONFIRM_PAY",
	"REPORT_TRANSACTION",
	"ATTEMPT_VIEW",
	"SHOW_QR",
	"RESUME",
] as const satisfies readonly WalletFlowEvent["type"][];

type WalletFlowConnectorEvent =
	| { type: "wallet.discovered"; wallets: readonly WalletInfo[] }
	| { type: "wallet.pairing"; pairing: WalletPairing }
	| { type: "wallet.watch"; event: WalletWatchEvent };

export type WalletFlowState =
	| "loading_options"
	| "choosing_asset"
	| "reserving"
	| "choosing_method"
	| "discovering"
	| "choosing_wallet"
	| "connecting"
	| "switching_network"
	| "ready"
	| "awaiting_signature"
	| "submitted"
	| "showing_instructions"
	| "detected"
	| "confirming"
	| "succeeded"
	| "failed"
	| "expired"
	| "under_review"
	| "resuming";

export type ReservationPhase = "waiting" | "pending" | null;

export function walletReservationPhase({
	value,
}: WalletFlowSnapshot): ReservationPhase {
	return value instanceof Object && "reserving" in value
		? value.reserving
		: null;
}

/** The one step a stablecoin view renders. */
export type WalletFlowStep =
	| WalletFlowState
	| "options_unavailable"
	| "phone_list"
	| "no_wallet";

type PayAgainTarget = "ready" | "discovery" | "showing_instructions";

type ResumeResult = {
	networks: readonly StablecoinNetworkOption[];
	attempt: StablecoinAttemptView | null;
};

type ResumeRoute = {
	target:
		| "loading_options"
		| "submitted"
		| "discovery"
		| "showing_instructions";
	patch: Partial<WalletFlowContext>;
};

type WalletSelection = {
	network: StablecoinNetworkOption;
	asset: StablecoinAssetOption;
};

function findSelection(
	networks: readonly StablecoinNetworkOption[],
	networkId: string,
	asset: string,
): WalletSelection | null {
	const network = networks.find((option) => option.id === networkId);
	const match = network?.assets.find(
		(option) => option.symbol === asset || option.assetId === asset,
	);
	return network && match ? { network, asset: match } : null;
}

function familyClient(
	networks: readonly StablecoinNetworkOption[],
	families: readonly StablecoinFamilyClient[],
	network: StablecoinNetworkOption,
): StablecoinFamilyClient | null {
	return (
		resolveStablecoinFamilies(networks, families).find(
			(resolved) => resolved.network.id === network.id,
		)?.client ?? null
	);
}

function serverRemainingMs(view: StablecoinAttemptView | null): number | null {
	if (!view) return null;
	if (view.stage === "expired") return 0;
	if (view.networkDelayed) return null;
	const remaining = Date.parse(view.expiresAt) - Date.parse(view.serverTime);
	return Number.isFinite(remaining) ? Math.max(0, remaining) : null;
}

function observeAttempt(
	attempt: StablecoinAttemptView | null,
	previous?: WalletFlowContext,
) {
	const remaining = serverRemainingMs(attempt);
	if (!attempt || remaining === null) return { attempt, attemptDeadline: null };
	let attemptDeadline = Date.now() + remaining;
	if (
		previous?.attempt?.id === attempt.id &&
		previous.attemptDeadline !== null &&
		Date.parse(attempt.expiresAt) <= Date.parse(previous.attempt.expiresAt)
	)
		attemptDeadline = Math.min(previous.attemptDeadline, attemptDeadline);
	return { attempt, attemptDeadline };
}

export function walletAttemptRemainingMs(
	context: WalletFlowContext,
	now = Date.now(),
): number | null {
	const remaining = serverRemainingMs(context.attempt);
	if (remaining === null || context.attemptDeadline === null) return null;
	return Math.max(0, Math.min(remaining, context.attemptDeadline - now));
}

function isCurrentAccount(
	context: WalletFlowContext,
	account: string | null,
): boolean {
	if (!context.session || account === null) return false;
	const current = context.session.account;
	return context.network?.family === "evm"
		? current.toLowerCase() === account.toLowerCase()
		: current === account;
}

function isPayerNote(code: WalletConnectorErrorCode | WalletFlowNote): boolean {
	return (
		code === "insufficient_funds" ||
		code === "insufficient_fee_funds" ||
		code === "user_rejected" ||
		code === "transfer_declined" ||
		code === "wallet_unavailable" ||
		code === "send_failed"
	);
}

function isOwnView(
	attempt: StablecoinAttemptView | null,
	view: StablecoinAttemptView,
): boolean {
	if (attempt === null || view.id !== attempt.id) return false;
	return !(Date.parse(view.serverTime) < Date.parse(attempt.serverTime));
}

function payAgainTarget(context: WalletFlowContext): PayAgainTarget {
	if (context.path === "wallet" && context.session !== null) return "ready";
	if (context.walletPath && context.path !== "manual") return "discovery";
	return "showing_instructions";
}

function alreadySent(attempt: StablecoinAttemptView | null) {
	return attempt?.stage === "awaiting_transfer" && attempt.txId !== null;
}

function reservationResult(attempt: StablecoinAttemptView | null) {
	return {
		...observeAttempt(attempt),
		txId: alreadySent(attempt) ? (attempt?.txId ?? null) : null,
		idempotencyKey: null,
		idempotencySelection: null,
		retryingReservation: false,
	};
}

function resumeRoute(
	context: WalletFlowContext,
	result: ResumeResult,
): ResumeRoute {
	const { attempt, networks } = result;
	const selection = attempt
		? findSelection(networks, attempt.network, attempt.asset)
		: null;
	if (attempt === null || selection === null)
		return { target: "loading_options", patch: { networks } };
	const client = familyClient(networks, context.families, selection.network);
	const sent = alreadySent(attempt);
	return {
		target: sent
			? "submitted"
			: client === null
				? "showing_instructions"
				: "discovery",
		patch: {
			networks,
			network: selection.network,
			asset: selection.asset,
			client,
			walletPath: client !== null,
			path: null,
			...reservationResult(attempt),
		},
	};
}

// STRUCTURAL: classifies thrown actor and connector errors from XState error events.
function connectorErrorCode(error: unknown): WalletConnectorErrorCode {
	if (isWalletConnectorError(error)) return error.code;
	if (isAbortError(error)) return "outcome_unknown";
	return "unknown";
}

function requireValue<T>(value: T | null, name: string): T {
	if (value === null) throw new Error(`wallet flow: ${name} is missing`);
	return value;
}

async function loadStablecoinNetworks(
	transport: CheckoutTransport,
	signal: AbortSignal,
): Promise<readonly StablecoinNetworkOption[]> {
	const { options } = await transport.paymentOptions(signal);
	return options.flatMap((option) =>
		option.type === "stablecoin" ? option.networks : [],
	);
}

const stageIs = (stage: StablecoinAttemptStage) =>
	({ type: "stageIs", params: { stage } }) as const;

const toConfirming = {
	guard: stageIs("confirming"),
	target: "#walletFlow.confirming",
};
const toSucceeded = {
	guard: stageIs("succeeded"),
	target: "#walletFlow.succeeded",
};
const toFailed = { guard: stageIs("failed"), target: "#walletFlow.failed" };
const settledRoutes = [
	toSucceeded,
	toFailed,
	{ guard: stageIs("under_review"), target: "#walletFlow.under_review" },
];
const progressRoutes = [
	{ guard: stageIs("detected"), target: "#walletFlow.detected" },
	toConfirming,
	...settledRoutes,
];

const payAgainRoutes = (trigger: "stage" | "view") =>
	(["ready", "discovery", "showing_instructions"] as const).map((to) => ({
		guard: { type: "paysAgain", params: { to, trigger } } as const,
		target: `#walletFlow.${to}`,
		actions: ["assignView", "clearTxId"] as const,
	}));

const note = (value: WalletFlowNote) =>
	({ type: "setNote", params: { note: value } }) as const;

const ownView = {
	guard: "ownView",
	actions: "assignView",
} as const;

const changeAsset = {
	target: "#walletFlow.choosing_asset",
	actions: ["disconnect", "resetSelection"],
} as const;

const sessionEnded = {
	guard: not("sessionAlive"),
	target: "#walletFlow.discovery.choosing_wallet",
	actions: note("connection_declined"),
} as const;

type WalletFlowMachineTypes = {
	context: WalletFlowContext;
	events: WalletFlowEvent | WalletFlowConnectorEvent;
	input: WalletFlowInput;
};

export const walletFlowMachine = setup({
	// SAFETY: XState v5 setup({ types }) uses an empty runtime object solely to carry phantom machine type parameters.
	types: {} as WalletFlowMachineTypes,
	actors: {
		loadOptions: fromPromise<
			readonly StablecoinNetworkOption[],
			{ transport: CheckoutTransport }
		>(({ input, signal }) => loadStablecoinNetworks(input.transport, signal)),
		reserve: fromPromise<
			StablecoinAttemptView | null,
			{ transport: CheckoutTransport; pay: CheckoutPayInput; retry: boolean }
		>(async ({ input, signal }) => {
			const { nextAction } = await input.transport.pay(input.pay, signal);
			if (nextAction.type === "complete") return null;
			if (
				nextAction.type !== "send_transfer" ||
				nextAction.attempt?.type !== "stablecoin"
			)
				throw new Error("wallet flow: pay did not return a transfer");
			if (!input.retry) return nextAction.attempt;
			signal.throwIfAborted();
			const current = await input.transport.attempt(signal);
			if (
				current?.type !== "stablecoin" ||
				!isOwnView(nextAction.attempt, current)
			)
				throw new Error(
					"wallet flow: could not verify the retried reservation",
				);
			return current;
		}),
		resume: fromPromise<
			ResumeResult,
			{
				transport: CheckoutTransport;
				networks: readonly StablecoinNetworkOption[];
			}
		>(async ({ input, signal }) => {
			const networks =
				input.networks.length > 0
					? input.networks
					: await loadStablecoinNetworks(input.transport, signal);
			const view = await input.transport.attempt(signal);
			return { networks, attempt: view?.type === "stablecoin" ? view : null };
		}),
		discoverWallets: fromCallback<
			WalletFlowConnectorEvent,
			{ connector: WalletConnector | null }
		>(({ input, sendBack }) => {
			try {
				return input.connector?.discover((wallets) =>
					sendBack({ type: "wallet.discovered", wallets }),
				);
			} catch {
				return undefined;
			}
		}),
		connectWallet: fromPromise<
			WalletSession,
			{ connector: WalletConnector; connect: WalletConnectInput }
		>(({ input, signal }) => {
			const { onPairing, ...connect } = input.connect;
			return input.connector.connect(
				{
					...connect,
					onPairing: (pairing) => {
						if (!signal.aborted) onPairing?.(pairing);
					},
				},
				signal,
			);
		}),
		watchSession: fromCallback<
			WalletFlowConnectorEvent,
			{ connector: WalletConnector; session: WalletSession }
		>(({ input, sendBack }) => {
			try {
				return input.connector.watch(input.session, (event) =>
					sendBack({ type: "wallet.watch", event }),
				);
			} catch {
				return undefined;
			}
		}),
		ensureNetwork: fromPromise<
			void,
			{
				connector: WalletConnector;
				session: WalletSession;
				network: StablecoinNetworkOption;
			}
		>(({ input, signal }) =>
			input.connector.ensureNetwork(
				{ session: input.session, network: walletNetwork(input.network) },
				signal,
			),
		),
		sendTransfer: fromPromise<
			WalletSendResult,
			{ connector: WalletConnector; send: WalletSendInput }
		>(({ input, signal }) => input.connector.send(input.send, signal)),
		reportTransaction: fromPromise<
			void,
			{ transport: CheckoutTransport; attemptId: string; txId: string | null }
		>(async ({ input, signal }) => {
			if (input.txId === null) return;
			try {
				await input.transport.reportTransaction(
					{ attemptId: input.attemptId, txId: input.txId },
					signal,
				);
			} catch {
				return;
			}
		}),
	},
	guards: {
		hasNetworks: ({ context }) => context.networks.length > 0,
		knownAsset: ({ context, event }) =>
			event.type === "CHOOSE_ASSET" &&
			findSelection(context.networks, event.network, event.asset) !== null,
		walletPath: ({ context }) => context.walletPath,
		ownView: ({ context, event }) =>
			event.type === "ATTEMPT_VIEW" && isOwnView(context.attempt, event.view),
		stageIs: ({ context }, params: { stage: StablecoinAttemptStage }) =>
			context.attempt?.stage === params.stage,
		attemptExpired: ({ context }) => serverRemainingMs(context.attempt) === 0,
		unsentAttemptExpired: ({ context }) =>
			context.txId === null && serverRemainingMs(context.attempt) === 0,
		paysAgain: (
			{ context, event },
			params: { to: PayAgainTarget; trigger: "stage" | "view" },
		) => {
			if (payAgainTarget(context) !== params.to) return false;
			if (params.trigger === "stage")
				return context.attempt?.stage === "partially_paid";
			return (
				event.type === "ATTEMPT_VIEW" &&
				isOwnView(context.attempt, event.view) &&
				event.view.stage === "partially_paid" &&
				event.view.remaining !== context.attempt?.remaining
			);
		},
		sessionAlive: ({ context }) => context.session !== null,
		discoverySettled: ({ context }) => context.discoverySettled,
		phoneListReplacesPay: ({ context }) =>
			context.handheld &&
			!context.wallets.some((wallet) => wallet.via === "injected"),
		knownWallet: ({ context, event }) =>
			event.type === "CHOOSE_WALLET" &&
			context.wallets.some((wallet) => wallet.id === event.walletId),
		qrHidden: ({ context }) => !context.qrShown,
		validTxId: ({ event }) =>
			event.type === "REPORT_TRANSACTION" && event.txId.trim() !== "",
		watchEnded: ({ event }) =>
			event.type === "wallet.watch" && event.event.type === "ended",
		sessionOnNetwork: ({ context }) =>
			context.session !== null &&
			context.session.chainId === context.network?.chainId,
	},
	actions: {
		assignView: assign(({ context, event }) => {
			if (event.type !== "ATTEMPT_VIEW") return {};
			return observeAttempt(event.view, context);
		}),
		clearTxId: assign({ txId: null }),
		clearNote: assign({ note: null }),
		setNote: assign((_, params: { note: WalletFlowNote }) => ({
			note: params.note,
		})),
		chooseAsset: assign(({ context, event }) => {
			if (event.type !== "CHOOSE_ASSET") return {};
			const selection = requireValue(
				findSelection(context.networks, event.network, event.asset),
				"selection",
			);
			const client = familyClient(
				context.networks,
				context.families,
				selection.network,
			);
			const customer = event.customer ?? context.customer;
			const key = JSON.stringify([
				selection.network.id,
				selection.asset.symbol,
				client !== null,
			]);
			const retryingReservation =
				context.idempotencySelection === key &&
				customer?.email === context.customer?.email &&
				customer?.firstName === context.customer?.firstName &&
				customer?.lastName === context.customer?.lastName &&
				context.idempotencyKey !== null;
			return {
				customer,
				network: selection.network,
				asset: selection.asset,
				client,
				walletPath: client !== null,
				idempotencySelection: key,
				retryingReservation,
				idempotencyKey: retryingReservation
					? context.idempotencyKey
					: context.createIdempotencyKey(),
			};
		}),
		disconnect: enqueueActions(({ context, enqueue }) => {
			enqueue.stopChild("watch");
			const { session, client } = context;
			if (session === null || client === null) return;
			enqueue(() => {
				try {
					client.connector.disconnect(session).catch(() => undefined);
				} catch {
					return;
				}
			});
			enqueue.assign({ session: null });
		}),
		resetSelection: assign({
			network: null,
			asset: null,
			client: null,
			walletPath: false,
			path: null,
			idempotencyKey: null,
			idempotencySelection: null,
			retryingReservation: false,
			attempt: null,
			attemptDeadline: null,
			wallets: [],
			wallet: null,
			pairing: null,
			appLink: null,
			txId: null,
			note: null,
			qrShown: false,
		}),
		openDiscovery: assign({ wallets: [], discoverySettled: false }),
		settleDiscovery: assign({ discoverySettled: true }),
		assignWallets: assign({
			wallets: ({ context, event }) =>
				event.type === "wallet.discovered" && context.network !== null
					? listWallets(event.wallets, context.network)
					: context.wallets,
		}),
		chooseWallet: assign(({ context, event }) => ({
			path: "wallet" as const,
			wallet:
				event.type === "CHOOSE_WALLET"
					? (context.wallets.find((wallet) => wallet.id === event.walletId) ??
						null)
					: null,
		})),
		assignPairing: assign({
			pairing: ({ context, event }) =>
				event.type === "wallet.pairing" ? event.pairing : context.pairing,
		}),
		clearPairing: assign({ pairing: null }),
		endSession: enqueueActions(({ enqueue }) => {
			enqueue.stopChild("watch");
			enqueue.assign({ session: null });
		}),
		openWatch: enqueueActions(({ context, enqueue }) => {
			if (context.session === null || context.client === null) return;
			enqueue.spawnChild("watchSession", {
				id: "watch",
				input: {
					connector: context.client.connector,
					session: context.session,
				},
			});
		}),
		applyWatch: assign({
			note: ({ context, event }) => {
				if (
					event.type === "wallet.watch" &&
					event.event.type === "account" &&
					isPayerNote(context.note) &&
					!isCurrentAccount(context, event.event.account)
				)
					return null;
				return context.note;
			},
			session: ({ context, event }) => {
				if (event.type !== "wallet.watch" || context.session === null)
					return context.session;
				if (event.event.type === "account")
					return { ...context.session, account: event.event.account };
				if (event.event.type === "network")
					return { ...context.session, chainId: event.event.chainId };
				return context.session;
			},
		}),
		networkReady: assign({
			session: ({ context }) =>
				context.session && context.network
					? { ...context.session, chainId: context.network.chainId }
					: context.session,
		}),
		prepareSend: assign(({ context }) => ({
			txId: null,
			sendingAccount: requireValue(context.session, "session").account,
			appLink:
				context.client && context.wallet
					? (context.client.connector.appLink?.({
							walletId: context.wallet.id,
						}) ?? null)
					: null,
		})),
		openInstructions: assign(({ context }) => ({
			path: "manual" as const,
			qrShown: context.qrShown || !context.handheld,
		})),
		showQr: assign({ qrShown: true }),
		reportManual: enqueueActions(({ context, event, enqueue }) => {
			if (event.type !== "REPORT_TRANSACTION" || context.attempt === null)
				return;
			enqueue.stopChild("manualReport");
			enqueue.spawnChild("reportTransaction", {
				id: "manualReport",
				input: {
					transport: context.transport,
					attemptId: context.attempt.id,
					txId: event.txId.trim(),
				},
			});
		}),
		closeInstructions: enqueueActions(({ enqueue }) => {
			enqueue.stopChild("manualReport");
			enqueue.assign({ qrShown: false });
		}),
	},
	delays: {
		discoveryWindow: WALLET_DISCOVERY_WINDOW_MS,
		detectedMinimum: WALLET_DETECTED_MIN_MS,
	},
}).createMachine({
	id: "walletFlow",
	context: ({ input }) => ({
		transport: input.transport,
		customer: input.customer,
		families: input.families,
		createIdempotencyKey: input.createIdempotencyKey,
		handheld: input.handheld,
		networks: input.networks,
		network: null,
		asset: null,
		client: null,
		walletPath: false,
		path: null,
		idempotencyKey: null,
		idempotencySelection: null,
		retryingReservation: false,
		attempt: null,
		attemptDeadline: null,
		wallets: [],
		discoverySettled: false,
		wallet: null,
		session: null,
		sendingAccount: null,
		pairing: null,
		appLink: null,
		txId: null,
		note: null,
		qrShown: false,
	}),
	initial: "loading_options",
	on: {
		"wallet.watch": [
			{ guard: "watchEnded", actions: "endSession" },
			{ actions: "applyWatch" },
		],
	},
	states: {
		loading_options: {
			initial: "fetching",
			always: { guard: "hasNetworks", target: "choosing_asset" },
			on: { RESUME: "resuming" },
			states: {
				fetching: {
					invoke: {
						src: "loadOptions",
						input: ({ context }) => ({ transport: context.transport }),
						onDone: [
							{
								guard: ({ event }) => event.output.length > 0,
								target: "#walletFlow.choosing_asset",
								actions: assign({ networks: ({ event }) => event.output }),
							},
							{ target: "failed" },
						],
						onError: [
							{ guard: ({ event }) => isAbortError(event.error) },
							{ target: "failed" },
						],
					},
				},
				failed: { on: { CHECK_AGAIN: "fetching" } },
			},
		},
		choosing_asset: {
			exit: "clearNote",
			on: {
				CHOOSE_ASSET: {
					guard: "knownAsset",
					target: "reserving",
					actions: "chooseAsset",
				},
				RESUME: "resuming",
			},
		},
		reserving: {
			initial: "waiting",
			states: {
				waiting: { after: { 150: "pending" } },
				pending: {},
			},
			invoke: {
				src: "reserve",
				input: ({ context }) => {
					const network = requireValue(context.network, "network");
					const asset = requireValue(context.asset, "asset");
					return {
						transport: context.transport,
						retry: context.retryingReservation,
						pay: {
							selection: {
								type: "stablecoin" as const,
								network: network.id,
								asset: asset.symbol,
								channel: context.walletPath
									? ("wallet" as const)
									: ("manual" as const),
							},
							idempotencyKey: requireValue(
								context.idempotencyKey,
								"idempotency key",
							),
							customer: context.customer,
						},
					};
				},
				onDone: [
					{
						guard: ({ event }) => event.output === null,
						target: "succeeded",
						actions: "resetSelection",
					},
					{
						guard: ({ event }) => alreadySent(event.output),
						target: "submitted",
						actions: assign(({ event }) => reservationResult(event.output)),
					},
					{
						guard: "walletPath",
						target: "discovery",
						actions: assign(({ event }) => reservationResult(event.output)),
					},
					{
						target: "showing_instructions",
						actions: assign(({ event }) => reservationResult(event.output)),
					},
				],
				onError: {
					target: "choosing_asset",
					actions: note("reserve_failed"),
				},
			},
		},
		discovery: {
			initial: "choosing_method",
			entry: "openDiscovery",
			invoke: {
				src: "discoverWallets",
				input: ({ context }) => ({
					connector: context.client?.connector ?? null,
				}),
			},
			after: { discoveryWindow: { actions: "settleDiscovery" } },
			always: [
				...progressRoutes,
				{ guard: "attemptExpired", target: "expired" },
			],
			on: {
				"wallet.discovered": { actions: "assignWallets" },
				ATTEMPT_VIEW: ownView,
				CHANGE_ASSET: changeAsset,
				CHECK_AGAIN: {
					guard: stateIn("#walletFlow.discovery.choosing_wallet"),
					target: ".discovering",
					reenter: true,
				},
			},
			states: {
				choosing_method: {
					always: {
						guard: and(["discoverySettled", "phoneListReplacesPay"]),
						target: "choosing_wallet",
					},
					on: {
						PAY_WITH_WALLET: "discovering",
						PAY_BY_SENDING: "#walletFlow.showing_instructions",
						BACK: changeAsset,
					},
				},
				discovering: {
					always: { guard: "discoverySettled", target: "choosing_wallet" },
					on: {
						PAY_BY_SENDING: "#walletFlow.showing_instructions",
						BACK: "choosing_method",
					},
				},
				choosing_wallet: {
					exit: "clearNote",
					on: {
						CHOOSE_WALLET: {
							guard: "knownWallet",
							target: "connecting",
							actions: "chooseWallet",
						},
						PAY_BY_SENDING: "#walletFlow.showing_instructions",
						SHOW_QR: {
							target: "#walletFlow.showing_instructions",
							actions: "showQr",
						},
						BACK: [
							{ guard: "phoneListReplacesPay", ...changeAsset },
							{ target: "choosing_method" },
						],
					},
				},
				connecting: {
					exit: "clearPairing",
					invoke: {
						src: "connectWallet",
						input: ({ context, self }) => ({
							connector: requireValue(context.client, "client").connector,
							connect: walletConnectInput(
								requireValue(context.network, "network"),
								requireValue(context.wallet, "wallet").id,
								(pairing) => self.send({ type: "wallet.pairing", pairing }),
							),
						}),
						onDone: {
							target: "#walletFlow.switching_network",
							actions: [
								assign({ session: ({ event }) => event.output }),
								"openWatch",
							],
						},
						onError: [
							{
								guard: ({ event }) =>
									connectorErrorCode(event.error) === "user_rejected",
								target: "choosing_wallet",
								actions: note("connection_declined"),
							},
							{ target: "choosing_wallet", actions: note("connection_failed") },
						],
					},
					on: {
						"wallet.pairing": { actions: "assignPairing" },
						BACK: "choosing_wallet",
					},
				},
			},
		},
		switching_network: {
			initial: "requesting",
			exit: "clearNote",
			always: [
				...progressRoutes,
				{ guard: "attemptExpired", target: "expired" },
				sessionEnded,
				{ guard: "sessionOnNetwork", target: "ready" },
			],
			on: {
				ATTEMPT_VIEW: ownView,
				CHANGE_ASSET: changeAsset,
			},
			states: {
				requesting: {
					invoke: {
						src: "ensureNetwork",
						input: ({ context }) => ({
							connector: requireValue(context.client, "client").connector,
							session: requireValue(context.session, "session"),
							network: requireValue(context.network, "network"),
						}),
						onDone: { target: "#walletFlow.ready", actions: "networkReady" },
						onError: [
							{
								guard: ({ event }) =>
									connectorErrorCode(event.error) === "user_rejected",
								target: "waiting",
							},
							{ target: "waiting", actions: note("switch_unavailable") },
						],
					},
				},
				waiting: {
					on: { CHECK_AGAIN: { target: "requesting", actions: "clearNote" } },
				},
			},
		},
		ready: {
			exit: "clearNote",
			always: [
				...progressRoutes,
				{ guard: "attemptExpired", target: "expired" },
				sessionEnded,
				{ guard: not("sessionOnNetwork"), target: "switching_network" },
			],
			on: {
				CONFIRM_PAY: [
					{
						guard: ({ context }) => walletAttemptRemainingMs(context) === 0,
						target: "expired",
					},
					{ guard: "sessionAlive", target: "awaiting_signature" },
				],
				ATTEMPT_VIEW: ownView,
				CHANGE_ASSET: changeAsset,
			},
		},
		awaiting_signature: {
			entry: "prepareSend",
			exit: assign({ sendingAccount: null }),
			always: progressRoutes,
			invoke: {
				src: "sendTransfer",
				input: ({ context }) => {
					const attempt = requireValue(context.attempt, "attempt");
					return {
						connector: requireValue(context.client, "client").connector,
						send: {
							session: requireValue(context.session, "session"),
							network: walletNetwork(requireValue(context.network, "network")),
							assetId: requireValue(context.asset, "asset").assetId,
							to: attempt.address,
							amount: attempt.remaining,
							decimals: attempt.decimals,
							paymentUri: attempt.paymentUri,
						},
					};
				},
				onDone: {
					target: "submitted",
					actions: assign({ txId: ({ event }) => event.output.txId }),
				},
				onError: [
					{
						guard: ({ context, event }) =>
							isPayerNote(connectorErrorCode(event.error)) &&
							!isCurrentAccount(context, context.sendingAccount),
						target: "ready",
					},
					{
						guard: ({ event }) =>
							isWalletConnectorError(event.error) &&
							event.error.code === "user_rejected",
						target: "ready",
						actions: note("transfer_declined"),
					},
					{
						guard: ({ event }) =>
							isWalletConnectorError(event.error) &&
							event.error.code === "insufficient_fee_funds",
						target: "ready",
						actions: note("insufficient_fee_funds"),
					},
					{
						guard: ({ event }) =>
							isWalletConnectorError(event.error) &&
							event.error.code === "insufficient_funds",
						target: "ready",
						actions: note("insufficient_funds"),
					},
					{
						guard: ({ event }) =>
							isWalletConnectorError(event.error) &&
							(event.error.code === "network_not_supported" ||
								event.error.code === "network_switch_unavailable"),
						target: "switching_network",
						actions: [
							assign({
								session: ({ context }) =>
									context.session === null
										? null
										: { ...context.session, chainId: "" },
							}),
							note("switch_unavailable"),
						],
					},
					{
						guard: ({ event }) =>
							isWalletConnectorError(event.error) &&
							event.error.code === "wallet_unavailable",
						target: "ready",
						actions: note("send_failed"),
					},
					{ target: "submitted", actions: assign({ txId: null }) },
				],
			},
			on: { ATTEMPT_VIEW: ownView },
		},
		submitted: {
			always: [
				...progressRoutes,
				{ guard: "unsentAttemptExpired", target: "expired" },
			],
			invoke: {
				src: "reportTransaction",
				input: ({ context }) => {
					const attempt = requireValue(context.attempt, "attempt");
					return {
						transport: context.transport,
						attemptId: attempt.id,
						txId: context.txId === attempt.txId ? null : context.txId,
					};
				},
			},
			on: {
				ATTEMPT_VIEW: [...payAgainRoutes("view"), ownView],
			},
		},
		showing_instructions: {
			entry: "openInstructions",
			exit: "closeInstructions",
			always: [
				...progressRoutes,
				{ guard: "attemptExpired", target: "expired" },
			],
			on: {
				SHOW_QR: { guard: "qrHidden", actions: "showQr" },
				REPORT_TRANSACTION: { guard: "validTxId", actions: "reportManual" },
				ATTEMPT_VIEW: ownView,
				BACK: [{ guard: "walletPath", target: "discovery" }, changeAsset],
				CHANGE_ASSET: changeAsset,
			},
		},
		detected: {
			initial: "holding",
			on: { ATTEMPT_VIEW: ownView },
			states: {
				holding: { after: { detectedMinimum: "shown" } },
				shown: {
					always: [toConfirming, ...settledRoutes, ...payAgainRoutes("stage")],
				},
			},
		},
		confirming: {
			always: [...settledRoutes, ...payAgainRoutes("stage")],
			on: { ATTEMPT_VIEW: ownView },
		},
		succeeded: { type: "final", entry: "disconnect" },
		failed: {
			entry: "disconnect",
			on: { CHANGE_ASSET: changeAsset },
		},
		expired: {
			entry: "disconnect",
			always: progressRoutes,
			on: { ATTEMPT_VIEW: ownView, CHANGE_ASSET: changeAsset },
		},
		under_review: {
			entry: "disconnect",
			always: [toSucceeded, toFailed],
			on: { ATTEMPT_VIEW: ownView },
		},
		resuming: {
			invoke: {
				src: "resume",
				input: ({ context }) => ({
					transport: context.transport,
					networks: context.networks,
				}),
				onDone: [
					{
						guard: ({ context, event }) =>
							resumeRoute(context, event.output).target === "loading_options",
						target: "loading_options",
						actions: assign(
							({ context, event }) => resumeRoute(context, event.output).patch,
						),
					},
					{
						guard: ({ context, event }) =>
							resumeRoute(context, event.output).target === "submitted",
						target: "submitted",
						actions: assign(
							({ context, event }) => resumeRoute(context, event.output).patch,
						),
					},
					{
						guard: ({ context, event }) =>
							resumeRoute(context, event.output).target === "discovery",
						target: "discovery",
						actions: assign(
							({ context, event }) => resumeRoute(context, event.output).patch,
						),
					},
					{
						target: "showing_instructions",
						actions: assign(
							({ context, event }) => resumeRoute(context, event.output).patch,
						),
					},
				],
				onError: [
					{ guard: ({ event }) => isAbortError(event.error) },
					{ target: "loading_options" },
				],
			},
		},
	},
});

/** The parts of a wallet flow snapshot the step helpers read. */
export type WalletFlowSnapshot = Pick<
	SnapshotFrom<typeof walletFlowMachine>,
	"value" | "context"
>;

/** Disconnects the wallet session a flow holds, if any; never throws. */
export async function disconnectWalletFlow(
	snapshot: WalletFlowSnapshot,
): Promise<void> {
	const { session, client } = snapshot.context;
	if (session === null || client === null) return;
	try {
		await client.connector.disconnect(session);
	} catch {
		return;
	}
}

/** The flow's state as one flat name, whichever compound state holds it. */
export function walletFlowState(snapshot: WalletFlowSnapshot): WalletFlowState {
	const { value } = snapshot;
	if (!(value instanceof Object)) return value;
	if ("discovery" in value) return value.discovery;
	if ("reserving" in value) return "reserving";
	if ("loading_options" in value) return "loading_options";
	if ("switching_network" in value) return "switching_network";
	return "detected";
}

/** The step a stablecoin view renders for the flow's state. */
export function walletFlowStep(snapshot: WalletFlowSnapshot): WalletFlowStep {
	const state = walletFlowState(snapshot);
	const { context, value } = snapshot;
	const injectedFound = context.wallets.some(
		(wallet) => wallet.via === "injected",
	);
	switch (state) {
		case "loading_options":
			return value instanceof Object &&
				"loading_options" in value &&
				value.loading_options === "failed"
				? "options_unavailable"
				: "loading_options";
		case "choosing_method":
			return context.handheld && !context.discoverySettled && !injectedFound
				? "discovering"
				: "choosing_method";
		case "choosing_wallet":
			if (context.handheld) return "phone_list";
			if (context.wallets.length > 0) return "choosing_wallet";
			return context.discoverySettled ? "no_wallet" : "discovering";
		default:
			return state;
	}
}

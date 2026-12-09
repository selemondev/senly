import type {
	CheckoutPayInput,
	CheckoutPayResult,
	CheckoutPaymentOption,
	CheckoutTransport,
	StablecoinAttemptView,
	StablecoinNetworkOption,
} from "../../src/checkout-client";
import {
	type StablecoinFamilyClient,
	type WalletConnectInput,
	type WalletConnectPairInput,
	type WalletConnectRequest,
	type WalletConnectSession,
	type WalletConnectSessionEvent,
	type WalletConnectTransport,
	type WalletConnector,
	WalletConnectorError,
	type WalletDeepLink,
	type WalletEnsureNetworkInput,
	type WalletInfo,
	type WalletPairing,
	type WalletSendInput,
	type WalletSendResult,
	type WalletSession,
	type WalletWatchEvent,
} from "../../src/wallet";
import type { WalletFlowInput } from "../../src/wallet-flow";

export const SIMULATED_RECIPIENT = "0x8ba1f109551bD432803012645Ac136ddd64DBA72";
export const SIMULATED_ACCOUNT = "0x71C7656EC7ab88b098defB751B7401B5f6d8976F";
export const SIMULATED_WALLETCONNECT_PROJECT_ID = "senly-simulated-project";
export const SIMULATED_PAIRING_URI =
	"wc:7f6e504bfad60b485450578e05678ed3e8e8c4751d3c6160be17160d63ec90f9@2?relay-protocol=irn&symKey=587d5484ce2a2a6ee3ba1962fdd7e8588e06200c46823bd18fbd67def96ad303";
export const SIMULATED_SERVER_TIME = "2026-11-18T12:00:00.000Z";
export const SIMULATED_EXPIRES_AT = "2026-11-18T12:15:00.000Z";

const USDC_DECIMALS = 6;

export const SIMULATED_NETWORKS: readonly StablecoinNetworkOption[] = [
	{
		id: "base",
		family: "evm",
		chainId: "8453",
		name: "Base",
		feeAsset: "ETH",
		explorerName: "Basescan",
		explorerTxUrl: "https://basescan.org/tx/{tx}",
		expectedWaitSeconds: 10,
		paymentUriVerified: true,
		assets: [
			{
				symbol: "USDC",
				assetId: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
				decimals: USDC_DECIMALS,
			},
		],
		walletConnectProjectId: SIMULATED_WALLETCONNECT_PROJECT_ID,
	},
	{
		id: "ethereum",
		family: "evm",
		chainId: "1",
		name: "Ethereum",
		feeAsset: "ETH",
		explorerName: "Etherscan",
		explorerTxUrl: "https://etherscan.io/tx/{tx}",
		expectedWaitSeconds: 60,
		paymentUriVerified: true,
		assets: [
			{
				symbol: "USDC",
				assetId: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
				decimals: USDC_DECIMALS,
			},
			{
				symbol: "USDT",
				assetId: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
				decimals: USDC_DECIMALS,
			},
		],
		walletConnectProjectId: SIMULATED_WALLETCONNECT_PROJECT_ID,
	},
	{
		id: "polygon",
		family: "evm",
		chainId: "137",
		name: "Polygon",
		feeAsset: "POL",
		explorerName: "Polygonscan",
		explorerTxUrl: "https://polygonscan.com/tx/{tx}",
		expectedWaitSeconds: 20,
		paymentUriVerified: false,
		assets: [
			{
				symbol: "USDC",
				assetId: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359",
				decimals: USDC_DECIMALS,
			},
		],
		walletConnectProjectId: null,
	},
];

export const SIMULATED_TRON_NETWORK: StablecoinNetworkOption = {
	id: "tron",
	family: "tron",
	chainId: "tron-mainnet",
	name: "Tron",
	feeAsset: "TRX",
	explorerName: "Tronscan",
	explorerTxUrl: "https://tronscan.org/#/transaction/{tx}",
	expectedWaitSeconds: 60,
	paymentUriVerified: false,
	assets: [
		{
			symbol: "USDT",
			assetId: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
			decimals: USDC_DECIMALS,
		},
	],
	walletConnectProjectId: null,
};

export const SIMULATED_INJECTED_WALLET: WalletInfo = {
	id: "io.metamask",
	name: "MetaMask",
	icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=",
	via: "injected",
};

export const SIMULATED_SECOND_WALLET: WalletInfo = {
	id: "io.rabby",
	name: "Rabby",
	icon: "data:image/png;base64,iVBORw0KGgo=",
	via: "injected",
};

export const SIMULATED_WALLETCONNECT_WALLET: WalletInfo = {
	id: "walletconnect",
	name: "WalletConnect",
	icon: null,
	via: "walletconnect",
};

export function simulatedAttemptView(
	overrides: Partial<StablecoinAttemptView> = {},
): StablecoinAttemptView {
	return {
		type: "stablecoin",
		id: "att_1",
		stage: "awaiting_transfer",
		network: "base",
		asset: "USDC",
		amount: "10354213",
		remaining: "10354213",
		decimals: USDC_DECIMALS,
		address: SIMULATED_RECIPIENT,
		paymentUri: null,
		expiresAt: SIMULATED_EXPIRES_AT,
		serverTime: SIMULATED_SERVER_TIME,
		txId: null,
		networkDelayed: false,
		...overrides,
	};
}

export function simulatedAbortError(): DOMException {
	return new DOMException("The operation was aborted.", "AbortError");
}

export type SimulatedCall<TArgs extends readonly unknown[]> = {
	readonly args: TArgs;
	readonly signal: AbortSignal | null;
};

type PendingCall<TArgs extends readonly unknown[], TResult> = {
	args: TArgs;
	resolve: (value: TResult | PromiseLike<TResult>) => void;
	// STRUCTURAL: mirrors Promise rejection reason, which may be an Error, DOMException, or provider RPC error object.
	reject: (error: unknown) => void;
};

export class SimulatedGate<TArgs extends readonly unknown[], TResult> {
	readonly calls: SimulatedCall<TArgs>[] = [];
	#held = false;
	#pending: PendingCall<TArgs, TResult>[] = [];
	#failures: { error: unknown }[] = [];
	readonly #answer: (...args: TArgs) => TResult | Promise<TResult>;

	constructor(answer: (...args: TArgs) => TResult | Promise<TResult>) {
		this.#answer = answer;
	}

	get pending(): number {
		return this.#pending.length;
	}

	get lastSignal(): AbortSignal | null {
		return this.calls.at(-1)?.signal ?? null;
	}

	hold(): this {
		this.#held = true;
		return this;
	}

	release(): this {
		this.#held = false;
		return this;
	}

	// STRUCTURAL: mirrors Promise rejection reason, which may be an Error, DOMException, or provider RPC error object.
	failNext(error: unknown): this {
		this.#failures.push({ error });
		return this;
	}

	resolve(value?: TResult): void {
		const call = this.#take();
		if (value === undefined) call.resolve(this.#settle(call.args));
		else call.resolve(value);
	}

	// STRUCTURAL: mirrors Promise rejection reason, which may be an Error, DOMException, or provider RPC error object.
	reject(error: unknown): void {
		this.#take().reject(error);
	}

	run(args: TArgs, signal: AbortSignal | null): Promise<TResult> {
		this.calls.push({ args, signal });
		if (signal?.aborted) return Promise.reject(simulatedAbortError());
		const failure = this.#failures.shift();
		if (failure) return Promise.reject(failure.error);
		if (!this.#held) return this.#settle(args);
		const { promise, resolve, reject } = Promise.withResolvers<TResult>();
		const call: PendingCall<TArgs, TResult> = { args, resolve, reject };
		this.#pending.push(call);
		signal?.addEventListener(
			"abort",
			() => {
				const index = this.#pending.indexOf(call);
				if (index === -1) return;
				this.#pending.splice(index, 1);
				reject(simulatedAbortError());
			},
			{ once: true },
		);
		return promise;
	}

	async #settle(args: TArgs): Promise<TResult> {
		await Promise.resolve();
		return this.#answer(...args);
	}

	#take(): PendingCall<TArgs, TResult> {
		const call = this.#pending.shift();
		if (!call) throw new Error("SimulatedGate: no pending call to settle");
		return call;
	}
}

export type SimulatedTransportOptions = {
	networks?: readonly StablecoinNetworkOption[];
	options?: readonly CheckoutPaymentOption[];
	attempt?: Partial<StablecoinAttemptView>;
};

export type SimulatedTransport = CheckoutTransport & {
	readonly gates: {
		readonly paymentOptions: SimulatedGate<
			[],
			{ currency: string; options: readonly CheckoutPaymentOption[] }
		>;
		readonly switchCurrency: SimulatedGate<[string], void>;
		readonly pay: SimulatedGate<[CheckoutPayInput], CheckoutPayResult>;
		readonly attempt: SimulatedGate<[], StablecoinAttemptView | null>;
		readonly reportTransaction: SimulatedGate<
			[{ attemptId: string; txId: string }],
			void
		>;
	};
	readonly attempts: readonly StablecoinAttemptView[];
	current(): StablecoinAttemptView | null;
	setCurrent(view: StablecoinAttemptView | null): void;
	update(patch: Partial<StablecoinAttemptView>): StablecoinAttemptView;
	advanceServerTime(ms: number): StablecoinAttemptView;
};

export function simulatedTransport(
	options: SimulatedTransportOptions = {},
): SimulatedTransport {
	const paymentOptions: readonly CheckoutPaymentOption[] = options.options ?? [
		{
			type: "stablecoin",
			currency: "USD",
			networks: options.networks ?? SIMULATED_NETWORKS,
		},
	];
	const attempts: StablecoinAttemptView[] = [];
	const byKey = new Map<string, StablecoinAttemptView>();
	let current: StablecoinAttemptView | null = null;

	const pay = (input: CheckoutPayInput): CheckoutPayResult => {
		const { selection, idempotencyKey } = input;
		if (!("type" in selection) || selection.type !== "stablecoin")
			return { nextAction: { type: "approve_on_phone" } };
		const known = byKey.get(idempotencyKey);
		if (known) return { nextAction: { type: "send_transfer", attempt: known } };
		const attempt = simulatedAttemptView({
			...options.attempt,
			id: `att_${attempts.length + 1}`,
			network: selection.network,
			asset: selection.asset,
		});
		attempts.push(attempt);
		byKey.set(idempotencyKey, attempt);
		current = attempt;
		return { nextAction: { type: "send_transfer", attempt } };
	};

	const gates = {
		paymentOptions: new SimulatedGate<
			[],
			{ currency: string; options: readonly CheckoutPaymentOption[] }
		>(() => ({ currency: "USD", options: paymentOptions })),
		switchCurrency: new SimulatedGate<[string], void>(() => undefined),
		pay: new SimulatedGate<[CheckoutPayInput], CheckoutPayResult>(pay),
		attempt: new SimulatedGate<[], StablecoinAttemptView | null>(() => current),
		reportTransaction: new SimulatedGate<
			[{ attemptId: string; txId: string }],
			void
		>(() => undefined),
	};

	const update = (patch: Partial<StablecoinAttemptView>) => {
		if (current === null) throw new Error("simulatedTransport: no attempt");
		current = { ...current, ...patch };
		return current;
	};

	return {
		gates,
		attempts,
		current: () => current,
		setCurrent: (view) => {
			current = view;
		},
		update,
		advanceServerTime: (ms) => {
			const serverTime = new Date(
				Date.parse(current?.serverTime ?? SIMULATED_SERVER_TIME) + ms,
			).toISOString();
			return update({ serverTime });
		},
		paymentOptions: (signal) => gates.paymentOptions.run([], signal),
		switchCurrency: (currency, signal) =>
			gates.switchCurrency.run([currency], signal),
		pay: (input, signal) => gates.pay.run([input], signal),
		attempt: (signal) => gates.attempt.run([], signal),
		reportTransaction: (input, signal) =>
			gates.reportTransaction.run([input], signal),
	};
}

export type SimulatedWalletConnectOptions = {
	links?: readonly WalletDeepLink[];
	account?: string;
	appLink?: string | null;
};

export type SimulatedWalletConnect = WalletConnectTransport & {
	readonly gate: SimulatedGate<[WalletConnectPairInput], WalletConnectSession>;
	readonly requests: SimulatedGate<[WalletConnectRequest], string>;
	readonly pairings: readonly WalletPairing[];
	readonly disconnects: number;
	readonly openWatches: number;
	setAccounts(accounts: readonly string[]): void;
	emit(event: WalletConnectSessionEvent): void;
};

export function simulatedWalletConnect(
	options: SimulatedWalletConnectOptions = {},
): SimulatedWalletConnect {
	const account = options.account ?? SIMULATED_ACCOUNT;
	const pairings: WalletPairing[] = [];
	const watchers = new Set<(event: WalletConnectSessionEvent) => void>();
	let accounts: readonly string[] = [];
	let disconnects = 0;
	let txCount = 0;
	const requests = new SimulatedGate<[WalletConnectRequest], string>(() => {
		txCount += 1;
		return `0x${txCount.toString(16).padStart(64, "0")}`;
	});
	const gate = new SimulatedGate<
		[WalletConnectPairInput],
		WalletConnectSession
	>((input) => {
		accounts = Object.values(input.namespaces).flatMap((namespace) =>
			namespace.chains.map((chain) => `${chain}:${account}`),
		);
		return {
			walletId: SIMULATED_WALLETCONNECT_WALLET.id,
			account,
			chainId: input.network.chainId,
			appLink: options.appLink ?? null,
			accounts: () => accounts,
			request: (request, signal) => requests.run([request], signal),
			watch: (onEvent) => {
				watchers.add(onEvent);
				return () => {
					watchers.delete(onEvent);
				};
			},
			disconnect: async () => {
				disconnects += 1;
				watchers.clear();
			},
		};
	});
	return {
		gate,
		requests,
		pairings,
		get disconnects() {
			return disconnects;
		},
		get openWatches() {
			return watchers.size;
		},
		setAccounts: (next) => {
			accounts = next;
		},
		emit: (event) => {
			for (const watcher of watchers) watcher(event);
		},
		connect: (input, onPairing, signal) => {
			const pairing: WalletPairing = {
				uri: SIMULATED_PAIRING_URI,
				links: options.links ?? [],
			};
			pairings.push(pairing);
			onPairing(pairing);
			return gate.run([input], signal);
		},
	};
}

export type SimulatedConnectorOptions = {
	family?: string;
	wallets?: readonly WalletInfo[];
	chainId?: string;
	account?: string;
	walletConnect?: WalletConnectTransport | null;
	appLink?: string | null;
	announceDelayMs?: number;
};

export type SimulatedConnector = WalletConnector & {
	readonly gates: {
		readonly connect: SimulatedGate<[WalletConnectInput], WalletSession>;
		readonly ensureNetwork: SimulatedGate<[WalletEnsureNetworkInput], void>;
		readonly send: SimulatedGate<[WalletSendInput], WalletSendResult>;
		readonly disconnect: SimulatedGate<[WalletSession], void>;
	};
	readonly chainId: string;
	readonly discoveries: number;
	readonly openDiscoveries: number;
	readonly openWatches: number;
	readonly walletRequests: number;
	announce(wallets: readonly WalletInfo[]): void;
	emit(event: WalletWatchEvent): void;
	switchChain(chainId: string): void;
};

export function simulatedConnector(
	options: SimulatedConnectorOptions = {},
): SimulatedConnector {
	const account = options.account ?? SIMULATED_ACCOUNT;
	const walletConnect = options.walletConnect ?? null;
	let chainId = options.chainId ?? "1";
	let wallets: readonly WalletInfo[] = [
		...(options.wallets ?? [SIMULATED_INJECTED_WALLET]),
		...(walletConnect ? [SIMULATED_WALLETCONNECT_WALLET] : []),
	];
	let discoveries = 0;
	let walletRequests = 0;
	let txCount = 0;
	const discoverers = new Set<(wallets: readonly WalletInfo[]) => void>();
	const watchers = new Set<(event: WalletWatchEvent) => void>();

	const emit = (event: WalletWatchEvent) => {
		for (const watcher of watchers) watcher(event);
	};

	const switchChain = (next: string) => {
		chainId = next;
		emit({ type: "network", chainId: next });
	};

	const gates = {
		connect: new SimulatedGate<[WalletConnectInput], WalletSession>(
			(input) => ({ walletId: input.walletId, account, chainId }),
		),
		ensureNetwork: new SimulatedGate<[WalletEnsureNetworkInput], void>(
			(input) => switchChain(input.network.chainId),
		),
		send: new SimulatedGate<[WalletSendInput], WalletSendResult>(() => {
			txCount += 1;
			return { txId: `0x${txCount.toString(16).padStart(64, "0")}` };
		}),
		disconnect: new SimulatedGate<[WalletSession], void>(() => {
			watchers.clear();
		}),
	};

	return {
		family: options.family ?? "evm",
		gates,
		get chainId() {
			return chainId;
		},
		get discoveries() {
			return discoveries;
		},
		get openDiscoveries() {
			return discoverers.size;
		},
		get openWatches() {
			return watchers.size;
		},
		get walletRequests() {
			return walletRequests;
		},
		announce: (next) => {
			wallets = next;
			for (const discoverer of discoverers) discoverer(wallets);
		},
		emit,
		switchChain,
		discover: (onChange) => {
			discoveries += 1;
			discoverers.add(onChange);
			const delay = options.announceDelayMs ?? 0;
			if (delay === 0) onChange(wallets);
			const timer =
				delay > 0
					? setTimeout(() => {
							if (discoverers.has(onChange)) onChange(wallets);
						}, delay)
					: undefined;
			return () => {
				clearTimeout(timer);
				discoverers.delete(onChange);
			};
		},
		connect: (input, signal) => {
			if (input.walletId !== SIMULATED_WALLETCONNECT_WALLET.id)
				return gates.connect.run([input], signal);
			if (walletConnect === null || input.walletConnectProjectId === null)
				return Promise.reject(new WalletConnectorError("wallet_unavailable"));
			return walletConnect.connect(
				{
					projectId: input.walletConnectProjectId,
					network: input.network,
					namespaces: {
						eip155: {
							chains: [`eip155:${input.network.chainId}`],
							methods: ["eth_sendTransaction"],
							events: ["chainChanged", "accountsChanged"],
						},
					},
				},
				input.onPairing ?? (() => undefined),
				signal,
			);
		},
		watch: (_session, onEvent) => {
			watchers.add(onEvent);
			return () => {
				watchers.delete(onEvent);
			};
		},
		ensureNetwork: (input, signal) => gates.ensureNetwork.run([input], signal),
		send: (input, signal) => {
			if (chainId !== input.network.chainId)
				return Promise.reject(
					new WalletConnectorError("network_not_supported"),
				);
			walletRequests += 1;
			return gates.send.run([input], signal);
		},
		disconnect: (session) => gates.disconnect.run([session], null),
		appLink: () => options.appLink ?? null,
	};
}

export function simulatedFamilyClient(
	connector: WalletConnector,
	deepLinks?: (input: { url: string }) => readonly WalletDeepLink[],
): StablecoinFamilyClient {
	return { family: connector.family, connector, deepLinks };
}

export type SimulatedStablecoinOptions = SimulatedConnectorOptions & {
	networks?: readonly StablecoinNetworkOption[];
	handheld?: boolean;
	withClient?: boolean;
	withWalletConnect?: boolean;
	attempt?: Partial<StablecoinAttemptView>;
};

export type SimulatedStablecoin = {
	transport: SimulatedTransport;
	connector: SimulatedConnector;
	walletConnect: SimulatedWalletConnect;
	client: StablecoinFamilyClient;
	input: WalletFlowInput;
};

export function simulatedStablecoin(
	options: SimulatedStablecoinOptions = {},
): SimulatedStablecoin {
	const networks = options.networks ?? SIMULATED_NETWORKS;
	const walletConnect = simulatedWalletConnect();
	const connector = simulatedConnector({
		...options,
		walletConnect: options.withWalletConnect === false ? null : walletConnect,
	});
	const client = simulatedFamilyClient(connector);
	const transport = simulatedTransport({
		networks: networks.length > 0 ? networks : SIMULATED_NETWORKS,
		attempt: options.attempt,
	});
	let keys = 0;
	return {
		transport,
		connector,
		walletConnect,
		client,
		input: {
			transport,
			networks,
			families: options.withClient === false ? [] : [client],
			handheld: options.handheld ?? false,
			customer: {
				email: "ada@example.com",
				firstName: "Ada",
				lastName: "Lovelace",
			},
			createIdempotencyKey: () => {
				keys += 1;
				return `key_${keys}`;
			},
		},
	};
}

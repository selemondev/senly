/**
 * npm install viem
 * pnpm add viem
 * yarn add viem
 * bun add viem
 */
import {
	type Address,
	BaseError,
	createWalletClient,
	custom,
	type EIP1193Provider,
	encodeFunctionData,
	erc20Abi,
	getAddress,
	type Hex,
	InsufficientFundsError,
	numberToHex,
	type WalletClient,
} from "viem";
import type {} from "viem/window";

import { explorerTxUrl } from "../stablecoin-checkout";
import {
	type StablecoinFamilyClient,
	WALLET_DISCOVERY_WINDOW_MS,
	type WalletConnectSession,
	type WalletConnectTransport,
	type WalletConnector,
	WalletConnectorError,
	type WalletConnectorErrorCode,
	type WalletDeepLink,
	type WalletInfo,
	type WalletNetwork,
	type WalletSession,
	type WalletWatchEvent,
} from "../wallet";
import { untilAborted } from "./abort";
import { walletFailure } from "./failure";

export type EvmWalletSource = {
	topic: string;
	url: string;
	checked: string;
};

export const EVM_WALLET_SOURCES: readonly EvmWalletSource[] = [
	{
		topic: "EIP-6963 wallet discovery",
		url: "https://eips.ethereum.org/EIPS/eip-6963",
		checked: "2026-11-27",
	},
	{
		topic: "viem wallet client over an EIP-1193 provider",
		url: "https://viem.sh/docs/clients/transports/custom",
		checked: "2026-11-27",
	},
	{
		topic: "viem InsufficientFundsError",
		url: "https://viem.sh/docs/glossary/errors",
		checked: "2026-11-27",
	},
	{
		topic: "MetaMask open-a-dapp link",
		url: "https://docs.metamask.io/metamask-connect/evm/guides/metamask-exclusive/use-deeplinks",
		checked: "2026-11-27",
	},
];

export const METAMASK_DAPP_LINK = "https://link.metamask.io/dapp/{url}";

export type EvmWalletsOptions = {
	/** An EIP-1193 provider that is already connected, such as wagmi's; replaces EIP-6963 discovery. */
	provider?: EIP1193Provider;
	/** The transport from `@senly/billing-core/wallets/walletconnect`; adds the WalletConnect row. */
	walletConnect?: WalletConnectTransport;
};

type Eip6963Info = {
	uuid: string;
	name: string;
	icon: string;
	rdns: string;
};

type InjectedWallet = {
	info: WalletInfo;
	provider: EIP1193Provider;
};

type InjectedLink = {
	kind: "injected";
	walletId: string;
	provider: EIP1193Provider;
	client: WalletClient;
	account: Address;
	listeners: Set<() => void>;
};

type WalletConnectLink = {
	kind: "walletconnect";
	walletId: string;
	session: WalletConnectSession;
	listeners: Set<() => void>;
};

type ConnectedLink = InjectedLink | WalletConnectLink;

const EVM_NAMESPACE = "eip155";
const WALLETCONNECT_WALLET: WalletInfo = {
	id: "walletconnect",
	name: "WalletConnect",
	icon: null,
	via: "walletconnect",
};
const BROWSER_WALLET_ID = "browser";
const BROWSER_WALLET_NAME = "Browser wallet";
const NO_OUTPUT_TRANSFER_TOKENS = new Set([
	"1:0xdac17f958d2ee523a2206206994597c13d831ec7",
]);
const NO_OUTPUT_TRANSFER_ABI = [
	{
		type: "function",
		name: "transfer",
		stateMutability: "nonpayable",
		inputs: [
			{ name: "_to", type: "address" },
			{ name: "_value", type: "uint256" },
		],
		outputs: [],
	},
] as const;
const REJECTION_CODES = new Set([4001, 5000]);
const UNKNOWN_CHAIN_CODES = new Set([4902]);
const TOKEN_BALANCE_MESSAGE =
	/transfer amount exceeds balance|insufficient balance/i;

function errorChain(error: Error): readonly Error[] {
	const chain: Error[] = [];
	let current: Error["cause"] = error;
	while (current instanceof Error && !chain.includes(current)) {
		chain.push(current);
		current = current.cause;
	}
	if (error instanceof BaseError) {
		error.walk((entry) => {
			if (entry instanceof Error && !chain.includes(entry)) chain.push(entry);
			return false;
		});
	}
	return chain;
}

function errorCode(error: Error): number | null {
	return "code" in error && Number.isInteger(Number(error.code))
		? Number(error.code)
		: null;
}

function errorText(error: Error): string {
	return (
		error instanceof BaseError
			? `${error.details} ${error.shortMessage}`
			: error.message
	).toLowerCase();
}

function hasCode(error: Error, codes: ReadonlySet<number>): boolean {
	return errorChain(error).some((entry) => {
		const code = errorCode(entry);
		return code !== null && codes.has(code);
	});
}

function sendErrorCode(error: Error): WalletConnectorErrorCode {
	const chain = errorChain(error);
	if (hasCode(error, REJECTION_CODES)) return "user_rejected";
	if (
		chain.some(
			(entry) =>
				entry instanceof InsufficientFundsError ||
				InsufficientFundsError.nodeMessage.test(errorText(entry)),
		)
	)
		return "insufficient_fee_funds";
	if (chain.some((entry) => TOKEN_BALANCE_MESSAGE.test(errorText(entry))))
		return "insufficient_funds";
	return "outcome_unknown";
}

function connectorError(
	code: WalletConnectorErrorCode,
	error: Error,
): WalletConnectorError {
	return new WalletConnectorError(code, error.message);
}

function caipChain(network: WalletNetwork): string {
	return `${EVM_NAMESPACE}:${network.chainId}`;
}

function caipAccountAddress(value: string): string {
	return value.split(":").at(-1) ?? value;
}

function chainIdOf(value: string): string {
	const raw = value.split(":").at(-1) ?? value;
	const parsed = raw.startsWith("0x") ? Number.parseInt(raw, 16) : Number(raw);
	return Number.isSafeInteger(parsed) ? String(parsed) : raw;
}

const ERC20_ASSET_ID = /^eip155:(\d+)\/erc20:(0x[0-9a-fA-F]{40})$/;

function tokenContract(network: WalletNetwork, assetId: string): Address {
	const caip = ERC20_ASSET_ID.exec(assetId);
	if (caip && caip[1] !== network.chainId)
		throw new WalletConnectorError("wallet_unavailable");
	return getAddress(caip?.[2] ?? assetId);
}

function transferCalldata(
	network: WalletNetwork,
	token: Address,
	to: string,
	amount: string,
): Hex {
	const args = [getAddress(to), BigInt(amount)] as const;
	return NO_OUTPUT_TRANSFER_TOKENS.has(
		`${network.chainId}:${token.toLowerCase()}`,
	)
		? encodeFunctionData({
				abi: NO_OUTPUT_TRANSFER_ABI,
				functionName: "transfer",
				args,
			})
		: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args });
}

function injectedWallet(
	detail: CustomEvent["detail"],
	id: string,
): InjectedWallet | null {
	if (detail === null || detail === undefined) return null;
	const info: Partial<Eip6963Info> = detail.info ?? {};
	const provider: Partial<EIP1193Provider> = detail.provider ?? {};
	if (!info.uuid || !info.name || !provider.request) return null;
	return {
		info: {
			id,
			name: info.name,
			icon: info.icon ?? null,
			via: "injected",
		},
		// SAFETY: `provider.request` was checked above; EIP-6963 announces an EIP-1193 provider.
		provider: detail.provider as EIP1193Provider,
	};
}

/** The EVM wallet entry: EIP-6963 wallets, `window.ethereum` as "Browser wallet", and WalletConnect when passed. */
export function evmWallets(
	options: EvmWalletsOptions = {},
): StablecoinFamilyClient {
	const transport = options.walletConnect ?? null;
	const announced = new Map<EIP1193Provider, InjectedWallet>();
	const discoverers = new Set<() => void>();
	let listening = false;
	let fallbackOpen = false;
	let link: ConnectedLink | null = null;

	const injectedList = (): readonly InjectedWallet[] => {
		if (options.provider)
			return [
				{
					info: {
						id: BROWSER_WALLET_ID,
						name: BROWSER_WALLET_NAME,
						icon: null,
						via: "injected",
					},
					provider: options.provider,
				},
			];
		if (announced.size > 0) return [...announced.values()];
		const ethereum = fallbackOpen ? globalThis.window?.ethereum : undefined;
		return ethereum
			? [
					{
						info: {
							id: BROWSER_WALLET_ID,
							name: BROWSER_WALLET_NAME,
							icon: null,
							via: "injected",
						},
						provider: ethereum,
					},
				]
			: [];
	};

	const walletList = (): readonly WalletInfo[] => [
		...injectedList().map((wallet) => wallet.info),
		...(transport ? [WALLETCONNECT_WALLET] : []),
	];

	const listen = () => {
		if (listening || options.provider || !("addEventListener" in globalThis))
			return;
		listening = true;
		globalThis.addEventListener("eip6963:announceProvider", (event) => {
			if (!(event instanceof CustomEvent)) return;
			const wallet = injectedWallet(
				event.detail,
				`injected-${announced.size + 1}`,
			);
			if (wallet === null || announced.has(wallet.provider)) return;
			announced.set(wallet.provider, wallet);
			for (const notify of discoverers) notify();
		});
	};

	const linkFor = (session: WalletSession): ConnectedLink => {
		if (link === null || link.walletId !== session.walletId)
			throw new WalletConnectorError("wallet_unavailable");
		return link;
	};

	const connectInjected = async (
		walletId: string,
		signal: AbortSignal,
	): Promise<WalletSession> => {
		const wallet = injectedList().find((entry) => entry.info.id === walletId);
		if (!wallet) throw new WalletConnectorError("wallet_unavailable");
		const client = createWalletClient({
			transport: custom(wallet.provider, { retryCount: 0 }),
		});
		try {
			const [account] = await untilAborted(client.requestAddresses(), signal);
			if (account === undefined)
				throw new WalletConnectorError("wallet_unavailable");
			const chainId = await untilAborted(client.getChainId(), signal);
			link = {
				kind: "injected",
				walletId,
				provider: wallet.provider,
				client,
				account,
				listeners: new Set(),
			};
			return { walletId, account, chainId: String(chainId) };
		} catch (error) {
			if (signal.aborted || error instanceof WalletConnectorError) throw error;
			const failure = walletFailure(error);
			throw connectorError(
				hasCode(failure, REJECTION_CODES)
					? "user_rejected"
					: "wallet_unavailable",
				failure,
			);
		}
	};

	const connector: WalletConnector = {
		family: "evm",
		discover: (onChange) => {
			listen();
			const notify = () => onChange(walletList());
			discoverers.add(notify);
			if (listening)
				globalThis.dispatchEvent(new Event("eip6963:requestProvider"));
			notify();
			const timer = setTimeout(() => {
				if (fallbackOpen) return;
				fallbackOpen = true;
				if (announced.size > 0) return;
				for (const notifyDiscoverer of discoverers) notifyDiscoverer();
			}, WALLET_DISCOVERY_WINDOW_MS);
			return () => {
				clearTimeout(timer);
				discoverers.delete(notify);
			};
		},
		connect: async (input, signal) => {
			signal.throwIfAborted();
			if (input.walletId !== WALLETCONNECT_WALLET.id)
				return connectInjected(input.walletId, signal);
			if (transport === null || input.walletConnectProjectId === null)
				throw new WalletConnectorError("wallet_unavailable");
			const session = await transport.connect(
				{
					projectId: input.walletConnectProjectId,
					network: input.network,
					namespaces: {
						[EVM_NAMESPACE]: {
							chains: [caipChain(input.network)],
							methods: ["eth_sendTransaction"],
							events: ["chainChanged", "accountsChanged"],
						},
					},
				},
				input.onPairing ?? (() => undefined),
				signal,
			);
			link = {
				kind: "walletconnect",
				walletId: session.walletId,
				session,
				listeners: new Set(),
			};
			return {
				walletId: session.walletId,
				account: session.account,
				chainId: session.chainId,
			};
		},
		watch: (session, onEvent) => {
			const current = linkFor(session);
			const emit = (event: WalletWatchEvent) => onEvent(event);
			let stop: () => void;
			if (current.kind === "walletconnect") {
				stop = current.session.watch((event) => {
					if (event.type === "ended") return emit({ type: "ended" });
					const value = event.values[0];
					if (value === undefined) return;
					if (event.name === "chainChanged")
						emit({ type: "network", chainId: chainIdOf(value) });
					if (event.name === "accountsChanged")
						emit({ type: "account", account: caipAccountAddress(value) });
				});
			} else {
				const onChain = (chainId: string) =>
					emit({ type: "network", chainId: chainIdOf(chainId) });
				const onAccounts = (accounts: readonly Address[]) => {
					const [account] = accounts;
					if (account !== undefined) current.account = getAddress(account);
					emit(
						account === undefined
							? { type: "ended" }
							: { type: "account", account },
					);
				};
				const onDisconnect = () => emit({ type: "ended" });
				current.provider.on("chainChanged", onChain);
				current.provider.on("accountsChanged", onAccounts);
				current.provider.on("disconnect", onDisconnect);
				stop = () => {
					current.provider.removeListener("chainChanged", onChain);
					current.provider.removeListener("accountsChanged", onAccounts);
					current.provider.removeListener("disconnect", onDisconnect);
				};
			}
			current.listeners.add(stop);
			return () => {
				current.listeners.delete(stop);
				stop();
			};
		},
		ensureNetwork: async ({ session, network }, signal) => {
			signal.throwIfAborted();
			const current = linkFor(session);
			if (current.kind === "walletconnect") {
				if (accountOnChain(current.session, network) === null)
					throw new WalletConnectorError("network_not_supported");
				return;
			}
			const chainId = await untilAborted(current.client.getChainId(), signal);
			if (String(chainId) === network.chainId) return;
			try {
				await untilAborted(
					current.client.request({
						method: "wallet_switchEthereumChain",
						params: [{ chainId: numberToHex(BigInt(network.chainId)) }],
					}),
					signal,
				);
			} catch (error) {
				if (signal.aborted) throw error;
				const failure = walletFailure(error);
				if (hasCode(failure, REJECTION_CODES))
					throw connectorError("user_rejected", failure);
				if (hasCode(failure, UNKNOWN_CHAIN_CODES))
					throw connectorError("network_not_supported", failure);
				throw connectorError("network_switch_unavailable", failure);
			}
		},
		send: async ({ session, network, assetId, to, amount }, signal) => {
			signal.throwIfAborted();
			const current = linkFor(session);
			let handed = false;
			try {
				const token = tokenContract(network, assetId);
				const data = transferCalldata(network, token, to, amount);
				if (current.kind === "walletconnect") {
					const from = accountOnChain(current.session, network);
					if (from === null)
						throw new WalletConnectorError("network_not_supported");
					handed = true;
					const txId = await current.session.request(
						{
							chain: caipChain(network),
							method: "eth_sendTransaction",
							params: [{ from, to: token, data }],
						},
						signal,
					);
					return { txId };
				}
				const chainId = await untilAborted(current.client.getChainId(), signal);
				if (String(chainId) !== network.chainId)
					throw new WalletConnectorError("network_not_supported");
				handed = true;
				const txId = await untilAborted(
					current.client.request(
						{
							method: "eth_sendTransaction",
							params: [{ from: current.account, to: token, data }],
						},
						{ retryCount: 0 },
					),
					signal,
				);
				return { txId };
			} catch (error) {
				if (error instanceof WalletConnectorError) throw error;
				if (!handed && signal.aborted) throw error;
				const failure = walletFailure(error);
				if (!handed) throw connectorError("wallet_unavailable", failure);
				if (signal.aborted) throw connectorError("outcome_unknown", failure);
				throw connectorError(sendErrorCode(failure), failure);
			}
		},
		disconnect: async (session) => {
			const current = link?.walletId === session.walletId ? link : null;
			if (current === null) return;
			link = null;
			for (const stop of current.listeners) stop();
			current.listeners.clear();
			if (current.kind === "walletconnect") await current.session.disconnect();
		},
		appLink: ({ walletId }) =>
			link?.kind === "walletconnect" && link.walletId === walletId
				? link.session.appLink
				: null,
	};

	return {
		family: "evm",
		connector,
		deepLinks: ({ url }): readonly WalletDeepLink[] => {
			const page = new URL(url);
			return [
				{
					walletId: "io.metamask",
					name: "MetaMask",
					href: METAMASK_DAPP_LINK.replace(
						"{url}",
						`${page.host}${page.pathname}${page.search}${page.hash}`,
					),
				},
			];
		},
		explorerTxUrl: ({ template, txId }) => explorerTxUrl(template, txId),
	};
}

function accountOnChain(
	session: WalletConnectSession,
	network: WalletNetwork,
): Address | null {
	const prefix = `${caipChain(network)}:`;
	const account = session.accounts().find((entry) => entry.startsWith(prefix));
	return account === undefined
		? null
		: getAddress(account.slice(prefix.length));
}

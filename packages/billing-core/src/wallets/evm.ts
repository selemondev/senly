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
	isAddress,
	isHex,
	numberToHex,
	type WalletClient,
} from "viem";
import type {} from "viem/window";

import { explorerTxUrl } from "../stablecoin-checkout";
import {
	type StablecoinFamilyClient,
	WALLET_DISCOVERY_WINDOW_MS,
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
import {
	type WalletConnectLink,
	watchWalletConnect,
} from "./walletconnect-events";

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

type Announcement = {
	info: { uuid: string; name: string; icon?: string | null };
	provider: EIP1193Provider;
};

function isAnnouncement(detail: CustomEvent["detail"]): detail is Announcement {
	const info = detail?.info;
	const provider = detail?.provider;
	/* oxlint-disable anti-slop/no-runtime-typeof -- Wallet extensions supply live methods across realms. Validate the original provider without copying or wrapping it. */
	return (
		typeof info?.uuid === "string" &&
		info.uuid.trim() !== "" &&
		typeof info.name === "string" &&
		info.name.trim() !== "" &&
		(info.icon == null || typeof info.icon === "string") &&
		typeof provider?.request === "function" &&
		typeof provider.on === "function" &&
		typeof provider.removeListener === "function"
	);
	/* oxlint-enable anti-slop/no-runtime-typeof */
}

function isWalletAccount(value: string | undefined): value is Address {
	return isHex(value) && isAddress(value, { strict: false });
}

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
	revision: number;
	listeners: Set<() => void>;
};

type ConnectedLink = InjectedLink | WalletConnectLink;

const EVM_NAMESPACE = "eip155";
const UINT256_HEX_LENGTH = 66;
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
	if (!isAnnouncement(detail)) return null;
	const { info, provider } = detail;
	return {
		info: {
			id,
			name: info.name.trim(),
			icon: info.icon ?? null,
			via: "injected",
		},
		provider,
	};
}

const announcementHandlers = new Set<(event: CustomEvent) => void>();
let listening = false;

function listenForWallets() {
	if (listening || !("addEventListener" in globalThis)) return;
	globalThis.addEventListener("eip6963:announceProvider", (event) => {
		if (!(event instanceof CustomEvent)) return;
		for (const handler of announcementHandlers) handler(event);
	});
	listening = true;
}

/** The EVM wallet entry: EIP-6963 wallets, `window.ethereum` as "Browser wallet", and WalletConnect when passed. */
export function evmWallets(
	options: EvmWalletsOptions = {},
): StablecoinFamilyClient {
	const transport = options.walletConnect ?? null;
	const announced = new Map<EIP1193Provider, InjectedWallet>();
	const discoverers = new Set<() => void>();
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

	const onAnnouncement = (event: CustomEvent) => {
		const wallet = injectedWallet(
			event.detail,
			`injected-${announced.size + 1}`,
		);
		if (wallet === null || announced.has(wallet.provider)) return;
		announced.set(wallet.provider, wallet);
		for (const notify of discoverers) notify();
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
			if (!isWalletAccount(account))
				throw new WalletConnectorError("wallet_unavailable");
			const chainId = await untilAborted(client.getChainId(), signal);
			signal.throwIfAborted();
			link = {
				kind: "injected",
				walletId,
				provider: wallet.provider,
				client,
				account,
				revision: 0,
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
			const notify = () => onChange(walletList());
			discoverers.add(notify);
			if (!options.provider) {
				listenForWallets();
				if (listening) {
					announcementHandlers.add(onAnnouncement);
					globalThis.dispatchEvent(new Event("eip6963:requestProvider"));
				}
			}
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
				if (!discoverers.size) announcementHandlers.delete(onAnnouncement);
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
			if (signal.aborted) {
				await session.disconnect().catch(() => undefined);
				signal.throwIfAborted();
			}
			link = {
				kind: "walletconnect",
				account: session.account,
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
			const unwatch = () => {
				if (current.listeners.delete(stop)) stop();
			};
			if (current.kind === "walletconnect") {
				stop = watchWalletConnect(
					current,
					`eip155:${current.session.chainId}`,
					chainIdOf,
					isWalletAccount,
					emit,
				);
			} else {
				const onDisconnect = () => {
					if (link === current) link = null;
					unwatch();
					emit({ type: "ended" });
				};
				const onChain = (chainId: string) => {
					current.revision++;
					emit({ type: "network", chainId: chainIdOf(chainId) });
				};
				const onAccounts = (accounts: readonly Address[]) => {
					const account = Array.isArray(accounts) ? accounts[0] : undefined;
					if (!isWalletAccount(account)) return onDisconnect();
					const next = getAddress(account);
					if (current.account !== next) current.revision++;
					current.account = next;
					emit({ type: "account", account });
				};
				stop = () => {
					current.provider.removeListener("chainChanged", onChain);
					current.provider.removeListener("accountsChanged", onAccounts);
					current.provider.removeListener("disconnect", onDisconnect);
				};
				current.provider.on("chainChanged", onChain);
				current.provider.on("accountsChanged", onAccounts);
				current.provider.on("disconnect", onDisconnect);
			}
			current.listeners.add(stop);
			return unwatch;
		},
		ensureNetwork: async ({ session, network }, signal) => {
			signal.throwIfAborted();
			const current = linkFor(session);
			if (current.kind === "walletconnect") {
				accountOnChain(current, network, session.account);
				return;
			}
			const chainId = await untilAborted(current.client.getChainId(), signal);
			signal.throwIfAborted();
			if (link !== current)
				throw new WalletConnectorError("wallet_unavailable");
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
		getBalance: async ({ session, network, assetId, decimals }, signal) => {
			signal.throwIfAborted();
			const current = linkFor(session);
			if (
				current.kind !== "injected" ||
				!Number.isInteger(decimals) ||
				decimals < 0 ||
				decimals > 255
			)
				throw new WalletConnectorError("wallet_unavailable");
			try {
				const account = getAddress(session.account);
				const revision = current.revision;
				const token = tokenContract(network, assetId);
				const verifySession = async () => {
					signal.throwIfAborted();
					const [chainId, accounts] = await untilAborted(
						Promise.all([
							current.provider.request({ method: "eth_chainId" }),
							current.provider.request({ method: "eth_accounts" }),
						]),
						signal,
					);
					signal.throwIfAborted();
					if (
						!isHex(chainId) ||
						chainId.toLowerCase() !== numberToHex(BigInt(network.chainId))
					)
						throw new WalletConnectorError("network_not_supported");
					const active = Array.isArray(accounts) ? accounts[0] : undefined;
					if (
						link !== current ||
						current.revision !== revision ||
						current.account !== account ||
						!isHex(active) ||
						getAddress(active) !== account
					)
						throw new WalletConnectorError("wallet_unavailable");
				};
				await verifySession();
				const data = encodeFunctionData({
					abi: erc20Abi,
					functionName: "balanceOf",
					args: [account],
				});
				const result = await untilAborted(
					current.provider.request({
						method: "eth_call",
						params: [{ to: token, data }, "latest"],
					}),
					signal,
				);
				if (!isHex(result) || result.length !== UINT256_HEX_LENGTH)
					throw new WalletConnectorError("wallet_unavailable");
				await verifySession();
				return { assetId, amount: BigInt(result).toString(), decimals };
			} catch (error) {
				if (signal.aborted || error instanceof WalletConnectorError)
					throw error;
				throw new WalletConnectorError("wallet_unavailable");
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
					const from = accountOnChain(current, network, session.account);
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
				const { account: from, revision } = current;
				if (from.toLowerCase() !== session.account.toLowerCase())
					throw new WalletConnectorError("wallet_unavailable");
				const chainId = await untilAborted(current.client.getChainId(), signal);
				signal.throwIfAborted();
				if (link !== current || current.revision !== revision)
					throw new WalletConnectorError("wallet_unavailable");
				if (String(chainId) !== network.chainId)
					throw new WalletConnectorError("network_not_supported");
				handed = true;
				const txId = await untilAborted(
					current.client.request(
						{
							method: "eth_sendTransaction",
							params: [{ from, to: token, data }],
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
	current: WalletConnectLink,
	network: WalletNetwork,
	reviewed: string,
): Address {
	if (
		current.account?.toLowerCase() !== reviewed.toLowerCase() ||
		!isAddress(reviewed, { strict: false })
	)
		throw new WalletConnectorError("wallet_unavailable");
	const prefix = `${caipChain(network)}:`;
	const accounts = current.session
		.accounts()
		.filter((entry) => entry.startsWith(prefix));
	if (!accounts.length) throw new WalletConnectorError("network_not_supported");
	if (
		!accounts.some(
			(entry) =>
				entry.slice(prefix.length).toLowerCase() === reviewed.toLowerCase(),
		)
	)
		throw new WalletConnectorError("wallet_unavailable");
	return getAddress(reviewed);
}

import { explorerTxUrl } from "../stablecoin-checkout";
import {
	type StablecoinFamilyClient,
	WALLET_DISCOVERY_WINDOW_MS,
	type WalletConnector,
	WalletConnectorError,
	type WalletConnectorErrorCode,
	type WalletDeepLink,
	type WalletInfo,
	type WalletNetwork,
	type WalletSession,
} from "../wallet";
import { untilAborted } from "./abort";
import { WalletRpcError, walletFailure } from "./failure";
import { TRONLINK_ICON } from "./tronlink-icon";

export { TRONLINK_ICON };

export type TronWalletSource = {
	topic: string;
	url: string;
	checked: string;
};

export const TRON_WALLET_SOURCES: readonly TronWalletSource[] = [
	{
		topic:
			"TIP-6963 provider discovery (TIP6963:announceProvider, TIP6963:requestProvider)",
		url: "https://github.com/tronprotocol/tips/blob/master/tip-6963.md",
		checked: "2026-11-28",
	},
	{
		topic: "TIP-1102 eth_requestAccounts returns one base58 account",
		url: "https://docs.tronlink.org/plugin-wallet/active-requests/",
		checked: "2026-11-28",
	},
	{
		topic:
			"TIP-3326 wallet_switchEthereumChain and the chainChanged and accountsChanged events",
		url: "https://docs.tronlink.org/plugin-wallet/passive-messages",
		checked: "2026-11-28",
	},
	{
		topic:
			"CAIP-2 tron reference is the last 4 bytes of the genesis block hash",
		url: "https://namespaces.chainagnostic.org/tron/caip2",
		checked: "2026-11-28",
	},
	{
		topic:
			"Broadcast codes: BANDWITH_ERROR, CONTRACT_VALIDATE_ERROR balance is not sufficient, TRANSACTION_EXPIRATION_ERROR and TAPOS_ERROR",
		url: "https://developers.tron.network/docs/broadcast-and-rpc-errors",
		checked: "2026-11-28",
	},
	{
		topic: "TronLink DeepLink open action, available since TronLink v4.10.0",
		url: "https://docs.tronlink.org/tronlink-app/deeplink/",
		checked: "2026-11-28",
	},
	{
		topic:
			"TronLink in-app browser injects tronWeb and TronLink; TIP-6963 and eth_requestAccounts support depends on the app version",
		url: "https://docs.tronlink.org/mobile/dapp-support/",
		checked: "2026-11-28",
	},
	{
		topic:
			"Legacy tron_requestAccounts on window.tronLink answers an empty string when locked, or code 200, 4000 or 4001",
		url: "https://docs.tronlink.org/plugin-wallet/active-requests/#legacy-tron_requestaccounts",
		checked: "2026-11-28",
	},
	{
		topic:
			"npm view @tronweb3/tronwallet-adapter-tronlink@1.3.0 dependencies: @tronweb3/tronwallet-abstract-adapter ^1.3.0",
		url: "https://www.npmjs.com/package/@tronweb3/tronwallet-adapter-tronlink/v/1.3.0",
		checked: "2026-11-28",
	},
];

export const TRONLINK_DEEP_LINK = "tronlinkoutside://pull.activity?param=";

export type TronTransaction = {
	readonly txID: string;
	readonly signature?: readonly string[];
};

export type TronContractParameter = {
	type: "address" | "uint256";
	value: string;
};

export type TronTriggerResult = {
	result: { result?: boolean; code?: string; message?: string };
	transaction?: TronTransaction;
};

export type TronBroadcastResult = {
	result?: boolean;
	txid?: string;
	code?: string;
	message?: string;
};

/** The part of the `tronWeb` instance TronLink injects that the entry calls. */
export type TronLinkWeb = {
	readonly defaultAddress?: { base58?: string | false };
	trx: {
		getBlockByNumber(block: number): Promise<{ blockID?: string }>;
		sign(transaction: TronTransaction): Promise<TronTransaction>;
		sendRawTransaction(
			transaction: TronTransaction,
		): Promise<TronBroadcastResult>;
	};
	transactionBuilder: {
		triggerSmartContract(
			contract: string,
			selector: string,
			options: { feeLimit: number },
			parameters: readonly TronContractParameter[],
			issuer: string,
		): Promise<TronTriggerResult>;
	};
};

export type TronChainInfo = { chainId: string };

export type TronProviderEvents = {
	accountsChanged: readonly string[];
	chainChanged: TronChainInfo;
};

export type TronRequest =
	| { method: "eth_requestAccounts" }
	| { method: "wallet_switchEthereumChain"; params: readonly [TronChainInfo] };

/** A TIP-1193 provider as TronLink announces it over TIP-6963 or injects as `window.tron`. */
export interface TronLinkProvider {
	readonly isTronLink?: boolean;
	readonly tronWeb: TronLinkWeb | false;
	request(request: TronRequest): Promise<readonly string[] | null>;
	on<E extends keyof TronProviderEvents>(
		event: E,
		listener: (payload: TronProviderEvents[E]) => void,
	): void;
	removeListener<E extends keyof TronProviderEvents>(
		event: E,
		listener: (payload: TronProviderEvents[E]) => void,
	): void;
}

export type TronLegacyConnectAnswer = "" | { code: number; message: string };

export type TronLegacyRequest =
	| { method: "tron_requestAccounts" }
	| { method: "wallet_switchEthereumChain"; params: readonly [TronChainInfo] };

/** The `window.tronLink` object older TronLink apps inject in their in-app browser. */
export interface TronLegacyLink {
	readonly tronWeb?: TronLinkWeb | false;
	request?(request: TronLegacyRequest): Promise<TronLegacyConnectAnswer | null>;
	on?: TronLinkProvider["on"];
	removeListener?: TronLinkProvider["removeListener"];
}

type TronPage = Window & {
	tron?: Partial<TronLinkProvider>;
	tronLink?: TronLegacyLink;
	tronWeb?: TronLinkWeb | false;
};

type Tip6963Info = {
	uuid: string;
	name: string;
	icon: string;
	rdns: string;
};

type InjectedWallet = {
	info: WalletInfo;
	provider: TronLinkProvider;
	legacy?: true;
};

type Link = {
	walletId: string;
	provider: TronLinkProvider;
	account: string | null;
	listeners: Set<() => void>;
};

const TRON_NAMESPACE = "tron";
const TRONLINK_ID = "org.tronlink.www";
const TRONLINK_NAME = "TronLink";
const TRONLINK_WALLET: WalletInfo = {
	id: TRONLINK_ID,
	name: TRONLINK_NAME,
	icon: TRONLINK_ICON,
	via: "injected",
};
const BROWSER_WALLET_ID = "browser";
const BROWSER_WALLET_NAME = "Browser wallet";
const ANNOUNCE_EVENT = "TIP6963:announceProvider";
const REQUEST_EVENT = "TIP6963:requestProvider";
const TRON_WEB_POLL_MS = 50;
const TRON_WEB_TIMEOUT_MS = 1_000;
const TRANSFER_SELECTOR = "transfer(address,uint256)";
// A fixed cap keeps the send to one wallet request; it can exceed what a transfer burns, and only the burned TRX is charged.
const FEE_LIMIT_SUN = 100_000_000;
const REJECTION_CODES = new Set([4001]);
const REJECTION_MESSAGE = /declined by user|user rejected/i;
const FEE_BALANCE_MESSAGE = /balance is not sufficient/i;
const UNACTIVATED_ACCOUNT_MESSAGE = /account \[\w+\] does not exist/i;
const TRON_ADDRESS = /^T[1-9A-HJ-NP-Za-km-z]{33}$/;
const TRC20_ASSET_ID = /^(tron:\d+)\/trc20:(T[1-9A-HJ-NP-Za-km-z]{33})$/;
const CAIP2_TRON = /^tron:(\d+)$/;
const HEX_CHAIN = /^0x[0-9a-f]{1,8}$/i;
const HEX_MESSAGE = /^(?:[0-9a-f]{2})+$/i;
const BASE_UNITS = /^[1-9]\d*$/;

/** The TIP-3326 hex chain id for a CAIP-2 Tron chain, such as `0x2b6653dc` for `tron:728126428`; null for any other id. */
export function tronHexChainId(caip2: string): string | null {
	const reference = CAIP2_TRON.exec(caip2)?.[1];
	if (reference === undefined) return null;
	const value = Number(reference);
	if (!Number.isSafeInteger(value) || value > 0xffff_ffff) return null;
	return `0x${value.toString(16).padStart(8, "0")}`;
}

function caip2Of(hexChainId: string): string {
	if (!HEX_CHAIN.test(hexChainId)) return hexChainId;
	return `${TRON_NAMESPACE}:${Number.parseInt(hexChainId, 16)}`;
}

function rejected(error: Error): boolean {
	const code = "code" in error ? Number(error.code) : Number.NaN;
	return REJECTION_CODES.has(code) || REJECTION_MESSAGE.test(error.message);
}

function readable(message: string | undefined): string {
	if (message === undefined) return "";
	if (!HEX_MESSAGE.test(message)) return message;
	const bytes = new Uint8Array(message.length / 2);
	for (let index = 0; index < bytes.length; index += 1)
		bytes[index] = Number.parseInt(message.slice(index * 2, index * 2 + 2), 16);
	return new TextDecoder().decode(bytes);
}

function connectorError(
	code: WalletConnectorErrorCode,
	error: Error,
): WalletConnectorError {
	return new WalletConnectorError(code, error.message);
}

function broadcastErrorCode(
	result: TronBroadcastResult,
): WalletConnectorErrorCode {
	if (result.code === "BANDWITH_ERROR") return "insufficient_fee_funds";
	if (result.code === "CONTRACT_VALIDATE_ERROR") {
		const message = readable(result.message);
		return FEE_BALANCE_MESSAGE.test(message) ||
			UNACTIVATED_ACCOUNT_MESSAGE.test(message)
			? "insufficient_fee_funds"
			: "wallet_unavailable";
	}
	if (
		result.code === "TRANSACTION_EXPIRATION_ERROR" ||
		result.code === "TAPOS_ERROR"
	)
		return "wallet_unavailable";
	return "outcome_unknown";
}

function tokenContract(network: WalletNetwork, assetId: string): string {
	const caip = TRC20_ASSET_ID.exec(assetId);
	if (caip && caip[1] !== network.chainId)
		throw new WalletConnectorError("wallet_unavailable");
	const contract = caip?.[2] ?? assetId;
	if (!TRON_ADDRESS.test(contract))
		throw new WalletConnectorError("wallet_unavailable");
	return contract;
}

function injectedWallet(
	detail: CustomEvent["detail"],
	id: string,
): InjectedWallet | null {
	if (detail === null || detail === undefined) return null;
	const info: Partial<Tip6963Info> = detail.info ?? {};
	const provider: Partial<TronLinkProvider> = detail.provider ?? {};
	if (!info.uuid || !info.name || !provider.request || !provider.on)
		return null;
	return {
		info: {
			id,
			name: info.name,
			icon: info.icon || (info.rdns === TRONLINK_ID ? TRONLINK_ICON : null),
			via: "injected",
		},
		// SAFETY: `request` and `on` were checked above; TIP-6963 announces a TIP-1193 provider.
		provider: detail.provider as TronLinkProvider,
	};
}

function injectedTron(page: TronPage | undefined): InjectedWallet | null {
	const tron = page?.tron;
	if (!tron?.request || !tron.on) return null;
	// SAFETY: `request` and `on` were checked above; `window.tron` is a TIP-1193 provider.
	const provider = tron as TronLinkProvider;
	return {
		info: provider.isTronLink
			? TRONLINK_WALLET
			: {
					id: BROWSER_WALLET_ID,
					name: BROWSER_WALLET_NAME,
					icon: null,
					via: "injected",
				},
		provider,
	};
}

function legacyTronLink(page: TronPage | undefined): InjectedWallet | null {
	if (page === undefined) return null;
	const legacy = page.tronLink;
	const tronWeb = (): TronLinkWeb | false =>
		page.tronLink?.tronWeb || page.tronWeb || false;
	if (!legacy?.request && tronWeb() === false) return null;
	const provider: TronLinkProvider = {
		isTronLink: true,
		get tronWeb() {
			return tronWeb();
		},
		request: async (request) => {
			if (request.method === "wallet_switchEthereumChain") {
				if (!legacy?.request)
					throw new WalletRpcError("Unsupported method", 4200);
				await legacy.request(request);
				return null;
			}
			const answer = legacy?.request
				? await legacy.request({ method: "tron_requestAccounts" })
				: { code: 200, message: "" };
			if (answer === null || answer === "")
				throw new WalletConnectorError(
					"wallet_unavailable",
					"TronLink is locked.",
				);
			if (answer.code !== 200)
				throw new WalletRpcError(answer.message, answer.code);
			return null;
		},
		on: (event, listener) => legacy?.on?.(event, listener),
		removeListener: (event, listener) =>
			legacy?.removeListener?.(event, listener),
	};
	return { info: TRONLINK_WALLET, provider, legacy: true };
}

async function approvedAccount(
	wallet: InjectedWallet,
	signal: AbortSignal,
): Promise<string> {
	const accounts = await untilAborted(
		wallet.provider.request({ method: "eth_requestAccounts" }),
		signal,
	);
	const approved = accounts?.[0];
	if (!wallet.legacy && !approved)
		throw new WalletConnectorError("wallet_unavailable");
	const deadline = Date.now() + TRON_WEB_TIMEOUT_MS;
	while (true) {
		signal.throwIfAborted();
		const web = wallet.provider.tronWeb;
		const account = web && (approved ?? web.defaultAddress?.base58);
		if (account) {
			if (!TRON_ADDRESS.test(account))
				throw new WalletConnectorError("wallet_unavailable");
			return account;
		}
		if (Date.now() >= deadline)
			throw new WalletConnectorError("wallet_unavailable");
		await untilAborted(
			new Promise<void>((resolve) => setTimeout(resolve, TRON_WEB_POLL_MS)),
			signal,
		);
	}
}

async function walletChain(
	provider: TronLinkProvider,
	signal: AbortSignal,
): Promise<string> {
	const tronWeb = provider.tronWeb;
	if (tronWeb === false) throw new WalletConnectorError("wallet_unavailable");
	const genesis = await untilAborted(tronWeb.trx.getBlockByNumber(0), signal);
	const blockId = genesis.blockID ?? "";
	if (blockId.length < 8) throw new WalletConnectorError("wallet_unavailable");
	return `0x${blockId.slice(-8).toLowerCase()}`;
}

/** The Tron wallet entry: TronLink and other TIP-6963 wallets, then `window.tron`, then the TronLink in-app browser's `window.tronLink`, and the TronLink app link. */
export function tronWallets(): StablecoinFamilyClient {
	const announced = new Map<TronLinkProvider, InjectedWallet>();
	const discoverers = new Set<() => void>();
	let listening = false;
	let fallbackOpen = false;
	let link: Link | null = null;

	const injectedList = (): readonly InjectedWallet[] => {
		if (announced.size > 0) return [...announced.values()];
		const page: TronPage | undefined = globalThis.window;
		const fallback = fallbackOpen
			? (injectedTron(page) ?? legacyTronLink(page))
			: null;
		return fallback ? [fallback] : [];
	};

	const listen = () => {
		if (listening || !("addEventListener" in globalThis)) return;
		listening = true;
		globalThis.addEventListener(ANNOUNCE_EVENT, (event) => {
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

	const linkFor = (session: WalletSession): Link => {
		if (link === null || link.walletId !== session.walletId)
			throw new WalletConnectorError("wallet_unavailable");
		return link;
	};

	const connector: WalletConnector = {
		family: TRON_NAMESPACE,
		discover: (onChange) => {
			listen();
			const notify = () =>
				onChange(injectedList().map((wallet) => wallet.info));
			discoverers.add(notify);
			if (listening) globalThis.dispatchEvent(new Event(REQUEST_EVENT));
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
			const wallet = injectedList().find(
				(entry) => entry.info.id === input.walletId,
			);
			if (!wallet) throw new WalletConnectorError("wallet_unavailable");
			try {
				const account = await approvedAccount(wallet, signal);
				const chainId = caip2Of(await walletChain(wallet.provider, signal));
				signal.throwIfAborted();
				link = {
					walletId: input.walletId,
					provider: wallet.provider,
					account,
					listeners: new Set(),
				};
				return { walletId: input.walletId, account, chainId };
			} catch (error) {
				if (signal.aborted || error instanceof WalletConnectorError)
					throw error;
				const failure = walletFailure(error);
				throw connectorError(
					rejected(failure) ? "user_rejected" : "wallet_unavailable",
					failure,
				);
			}
		},
		watch: (session, onEvent) => {
			const current = linkFor(session);
			const onChain = ({ chainId }: TronChainInfo) =>
				onEvent({ type: "network", chainId: caip2Of(chainId) });
			const onAccounts = (accounts: readonly string[]) => {
				const [account] = accounts;
				if (!account || !TRON_ADDRESS.test(account)) {
					current.account = null;
					return onEvent({ type: "ended" });
				}
				current.account = account;
				onEvent({ type: "account", account });
			};
			current.provider.on("chainChanged", onChain);
			current.provider.on("accountsChanged", onAccounts);
			const stop = () => {
				current.provider.removeListener?.("chainChanged", onChain);
				current.provider.removeListener?.("accountsChanged", onAccounts);
			};
			current.listeners.add(stop);
			return () => {
				if (current.listeners.delete(stop)) stop();
			};
		},
		ensureNetwork: async ({ session, network }, signal) => {
			signal.throwIfAborted();
			const current = linkFor(session);
			const target = tronHexChainId(network.chainId);
			if (target === null)
				throw new WalletConnectorError("network_not_supported");
			const chain = await walletChain(current.provider, signal);
			signal.throwIfAborted();
			if (link !== current)
				throw new WalletConnectorError("wallet_unavailable");
			if (chain === target) return;
			try {
				await untilAborted(
					current.provider.request({
						method: "wallet_switchEthereumChain",
						params: [{ chainId: target }],
					}),
					signal,
				);
				signal.throwIfAborted();
				if ((await walletChain(current.provider, signal)) !== target)
					throw new WalletConnectorError("network_switch_unavailable");
			} catch (error) {
				if (signal.aborted) throw error;
				throw connectorError(
					"network_switch_unavailable",
					walletFailure(error),
				);
			}
		},
		send: async ({ session, network, assetId, to, amount }, signal) => {
			signal.throwIfAborted();
			const current = linkFor(session);
			const { account } = session;
			let changed: WalletConnectorErrorCode | null = null;
			const stop = connector.watch(session, (event) => {
				if (event.type === "network") {
					if (event.chainId !== network.chainId)
						changed = "network_not_supported";
				} else if (event.type === "ended" || event.account !== account) {
					changed = "wallet_unavailable";
				}
			});
			const activeWallet = () => {
				signal.throwIfAborted();
				if (changed) throw new WalletConnectorError(changed);
				const web = current.provider.tronWeb;
				if (
					!web ||
					link !== current ||
					current.account !== account ||
					(web.defaultAddress && web.defaultAddress.base58 !== account)
				)
					throw new WalletConnectorError("wallet_unavailable");
				return web;
			};
			let stage: "building" | "awaiting_signature" | "broadcasting" =
				"building";
			try {
				const contract = tokenContract(network, assetId);
				if (!TRON_ADDRESS.test(to) || !BASE_UNITS.test(amount))
					throw new WalletConnectorError("wallet_unavailable");
				const target = tronHexChainId(network.chainId);
				if (
					target === null ||
					(await walletChain(current.provider, signal)) !== target
				)
					throw new WalletConnectorError("network_not_supported");
				const tronWeb = activeWallet();
				const built = await untilAborted(
					tronWeb.transactionBuilder.triggerSmartContract(
						contract,
						TRANSFER_SELECTOR,
						{ feeLimit: FEE_LIMIT_SUN },
						[
							{ type: "address", value: to },
							{ type: "uint256", value: amount },
						],
						account,
					),
					signal,
				);
				if (built.result.result !== true || built.transaction === undefined)
					throw new WalletConnectorError(
						FEE_BALANCE_MESSAGE.test(readable(built.result.message))
							? "insufficient_fee_funds"
							: "wallet_unavailable",
					);
				const signer = activeWallet();
				stage = "awaiting_signature";
				const signed = await untilAborted(
					signer.trx.sign(built.transaction),
					signal,
				);
				const broadcaster = activeWallet();
				stage = "broadcasting";
				const broadcast = await untilAborted(
					broadcaster.trx.sendRawTransaction(signed),
					signal,
				);
				if (broadcast.result !== true)
					throw new WalletConnectorError(
						broadcastErrorCode(broadcast),
						readable(broadcast.message) || broadcast.code,
					);
				return { txId: broadcast.txid ?? signed.txID };
			} catch (error) {
				if (error instanceof WalletConnectorError) throw error;
				if (stage === "building" && signal.aborted) throw error;
				const failure = walletFailure(error);
				if (stage === "building")
					throw connectorError("wallet_unavailable", failure);
				if (signal.aborted || stage === "broadcasting")
					throw connectorError("outcome_unknown", failure);
				throw connectorError(
					rejected(failure) ? "user_rejected" : "outcome_unknown",
					failure,
				);
			} finally {
				stop();
			}
		},
		disconnect: async (session) => {
			const current = link?.walletId === session.walletId ? link : null;
			if (current === null) return;
			link = null;
			for (const stop of current.listeners) stop();
			current.listeners.clear();
		},
	};

	return {
		family: TRON_NAMESPACE,
		connector,
		deepLinks: ({ url }): readonly WalletDeepLink[] => [
			{
				walletId: TRONLINK_ID,
				name: TRONLINK_NAME,
				href: `${TRONLINK_DEEP_LINK}${encodeURIComponent(
					JSON.stringify({
						url,
						action: "open",
						protocol: "TronLink",
						version: "1.0",
					}),
				)}`,
			},
		],
		explorerTxUrl: ({ template, txId }) => explorerTxUrl(template, txId),
	};
}

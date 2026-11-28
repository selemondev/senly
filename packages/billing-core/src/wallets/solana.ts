/**
 * npm install @solana/kit @solana-program/token @wallet-standard/app @solana/wallet-standard-features @solana-mobile/wallet-standard-mobile
 * pnpm add @solana/kit @solana-program/token @wallet-standard/app @solana/wallet-standard-features @solana-mobile/wallet-standard-mobile
 * yarn add @solana/kit @solana-program/token @wallet-standard/app @solana/wallet-standard-features @solana-mobile/wallet-standard-mobile
 * bun add @solana/kit @solana-program/token @wallet-standard/app @solana/wallet-standard-features @solana-mobile/wallet-standard-mobile
 */
import {
	registerMwa,
	SolanaMobileWalletAdapterWalletName,
} from "@solana-mobile/wallet-standard-mobile";
import {
	findAssociatedTokenPda,
	getTransferCheckedInstruction,
	TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import {
	AccountRole,
	type Address,
	address,
	appendTransactionMessageInstruction,
	compileTransaction,
	createSolanaRpc,
	createTransactionMessage,
	getBase58Decoder,
	getBase64EncodedWireTransaction,
	getTransactionEncoder,
	isAddress,
	isSolanaError,
	pipe,
	SOLANA_ERROR__TRANSACTION_ERROR__INSUFFICIENT_FUNDS_FOR_FEE,
	setTransactionMessageFeePayer,
	setTransactionMessageLifetimeUsingBlockhash,
	type Transaction,
} from "@solana/kit";
import {
	SolanaSignAndSendTransaction,
	type SolanaSignAndSendTransactionFeature,
} from "@solana/wallet-standard-features";
import { getWallets, type Wallets } from "@wallet-standard/app";

import { explorerTxUrl } from "../stablecoin-checkout";
import {
	type StablecoinFamilyClient,
	type WalletAppIdentity,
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

export type SolanaWalletSource = {
	topic: string;
	url: string;
	checked: string;
};

export const SOLANA_WALLET_SOURCES: readonly SolanaWalletSource[] = [
	{
		topic: "Wallet Standard discovery with getWallets",
		url: "https://github.com/wallet-standard/wallet-standard/blob/master/packages/core/app/README.md",
		checked: "2026-11-28",
	},
	{
		topic: "solana:signAndSendTransaction feature",
		url: "https://github.com/anza-xyz/wallet-standard/blob/master/packages/core/features/src/signAndSendTransaction.ts",
		checked: "2026-11-28",
	},
	{
		topic: "Mobile Wallet Adapter registerMwa for web apps",
		url: "https://docs.solanamobile.com/mobile-wallet-adapter/web-installation",
		checked: "2026-11-28",
	},
	{
		topic: "@solana/kit transaction messages and RPC",
		url: "https://www.solanakit.com/docs",
		checked: "2026-11-28",
	},
	{
		topic: "WalletConnect solana_signAndSendTransaction signs and sends",
		url: "https://docs.reown.com/advanced/multichain/rpc-reference/solana-rpc",
		checked: "2026-11-28",
	},
	{
		topic: "TransactionError::InsufficientFundsForFee",
		url: "https://docs.rs/solana-transaction-error/latest/solana_transaction_error/enum.TransactionError.html",
		checked: "2026-11-28",
	},
	{
		topic: "Phantom browse deeplink",
		url: "https://docs.phantom.com/phantom-deeplinks/other-methods/browse",
		checked: "2026-11-28",
	},
];

export const PHANTOM_BROWSE_LINK =
	"https://phantom.com/ul/browse/{url}?ref={ref}";

type ChainIdentifier = `${string}:${string}`;

export type SolanaWalletChain = {
	caip2: string;
	chain: ChainIdentifier;
	/** Default JSON-RPC URL; null when the public endpoint refuses browser traffic and `rpcUrls` must name one. */
	rpcUrl: string | null;
};

export const SOLANA_WALLET_CHAINS: readonly SolanaWalletChain[] = [
	{
		caip2: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
		chain: "solana:mainnet",
		rpcUrl: null,
	},
	{
		caip2: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
		chain: "solana:devnet",
		rpcUrl: "https://api.devnet.solana.com",
	},
	{
		caip2: "solana:localnet",
		chain: "solana:localnet",
		rpcUrl: "http://127.0.0.1:8899",
	},
];

export type SolanaWalletsOptions = {
	/** The transport from `@senly/billing-core/wallets/walletconnect`; adds the WalletConnect row. */
	walletConnect?: WalletConnectTransport;
	/** Name and icon the Mobile Wallet Adapter wallet shows; the URI is always the page origin and the name defaults to the host name. */
	app?: Partial<WalletAppIdentity>;
	/**
	 * JSON-RPC URL per CAIP-2 chain id, used only to read a recent blockhash for the transfer.
	 * Required for Solana mainnet (`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`): without it `send`
	 * fails with `wallet_unavailable` before the wallet is asked. Devnet and localnet default to
	 * `https://api.devnet.solana.com` and `http://127.0.0.1:8899`.
	 */
	rpcUrls?: Readonly<Partial<Record<string, string>>>;
};

type StandardWallet = ReturnType<Wallets["get"]>[number];
type StandardAccount = StandardWallet["accounts"][number];

type StandardFeatures = {
	"standard:connect": {
		readonly connect: (input?: {
			readonly silent?: boolean;
		}) => Promise<{ readonly accounts: readonly StandardAccount[] }>;
	};
	"standard:disconnect": { readonly disconnect: () => Promise<void> };
	"standard:events": {
		readonly on: (
			event: "change",
			listener: (properties: {
				readonly accounts?: readonly StandardAccount[];
				readonly chains?: StandardWallet["chains"];
			}) => void,
		) => () => void;
	};
	[SolanaSignAndSendTransaction]: SolanaSignAndSendTransactionFeature[typeof SolanaSignAndSendTransaction];
};

type StandardLink = {
	kind: "standard";
	walletId: string;
	wallet: StandardWallet;
	account: StandardAccount;
	listeners: Set<() => void>;
};

type WalletConnectLink = {
	kind: "walletconnect";
	walletId: string;
	session: WalletConnectSession;
	listeners: Set<() => void>;
};

type ConnectedLink = StandardLink | WalletConnectLink;

const SOLANA_NAMESPACE = "solana";
const WALLETCONNECT_METHOD = "solana_signAndSendTransaction";
const WALLETCONNECT_WALLET: WalletInfo = {
	id: "walletconnect",
	name: "WalletConnect",
	icon: null,
	via: "walletconnect",
};

let mwaChain: ChainIdentifier = "solana:mainnet";

/** Picks the chain of the network being connected when Mobile Wallet Adapter authorizes. */
export const MOBILE_WALLET_ADAPTER_CHAIN_SELECTOR = {
	select: async (
		chains: readonly ChainIdentifier[],
	): Promise<ChainIdentifier> => {
		if (!chains.includes(mwaChain))
			throw new WalletConnectorError("network_not_supported");
		return mwaChain;
	},
};
const REJECTION_CODES = new Set([4001, 5000]);
const REJECTION_MESSAGE = /reject|declined/i;
const FEE_FUNDS_MESSAGE =
	/InsufficientFundsForFee|insufficient funds for fee|no record of a prior credit/i;
const TOKEN_BALANCE_MESSAGE =
	/custom program error: 0x1\b|insufficient funds|insufficient balance/i;
const SPL_ASSET_ID = /^(solana:[^/]+)\/token:(.+)$/;
const BASE_UNITS = /^[1-9]\d*$/;

let mwaRegistered = false;

function feature<K extends keyof StandardFeatures>(
	wallet: StandardWallet,
	name: K,
): StandardFeatures[K] | null {
	const value = wallet.features[name];
	if (!(value instanceof Object)) return null;
	// SAFETY: Wallet Standard fixes the shape of every named feature it defines.
	return value as StandardFeatures[K];
}

function errorChain(error: Error): readonly Error[] {
	const chain: Error[] = [];
	let current: Error["cause"] = error;
	while (current instanceof Error && !chain.includes(current)) {
		chain.push(current);
		current = current.cause;
	}
	return chain;
}

function isRejection(error: Error): boolean {
	return (
		("code" in error && REJECTION_CODES.has(Number(error.code))) ||
		REJECTION_MESSAGE.test(error.message)
	);
}

function sendErrorCode(error: Error): WalletConnectorErrorCode {
	const chain = errorChain(error);
	if (chain.some(isRejection)) return "user_rejected";
	if (
		chain.some(
			(entry) =>
				isSolanaError(
					entry,
					SOLANA_ERROR__TRANSACTION_ERROR__INSUFFICIENT_FUNDS_FOR_FEE,
				) || FEE_FUNDS_MESSAGE.test(entry.message),
		)
	)
		return "insufficient_fee_funds";
	if (chain.some((entry) => TOKEN_BALANCE_MESSAGE.test(entry.message)))
		return "insufficient_funds";
	return "outcome_unknown";
}

function connectorError(
	code: WalletConnectorErrorCode,
	error: Error,
): WalletConnectorError {
	return new WalletConnectorError(code, error.message);
}

function pinnedChain(network: WalletNetwork): SolanaWalletChain {
	const pinned = SOLANA_WALLET_CHAINS.find(
		(entry) => entry.caip2 === network.chainId,
	);
	if (pinned === undefined)
		throw new WalletConnectorError("network_not_supported");
	return pinned;
}

function caip2Of(chain: string): string {
	return (
		SOLANA_WALLET_CHAINS.find((entry) => entry.chain === chain)?.caip2 ?? chain
	);
}

function tokenMint(network: WalletNetwork, assetId: string): Address {
	const caip = SPL_ASSET_ID.exec(assetId);
	if (caip && caip[1] !== network.chainId)
		throw new WalletConnectorError("wallet_unavailable");
	return solanaAddress(caip?.[2] ?? assetId);
}

function solanaAddress(value: string): Address {
	if (!isAddress(value)) throw new WalletConnectorError("wallet_unavailable");
	return address(value);
}

function referenceKey(paymentUri: string | null): Address {
	const reference =
		paymentUri !== null && URL.canParse(paymentUri)
			? new URL(paymentUri).searchParams.get("reference")
			: null;
	if (reference === null) throw new WalletConnectorError("wallet_unavailable");
	return solanaAddress(reference);
}

function baseUnits(amount: string): bigint {
	if (!BASE_UNITS.test(amount))
		throw new WalletConnectorError("wallet_unavailable");
	return BigInt(amount);
}

function signsAndSends(wallet: StandardWallet): boolean {
	return feature(wallet, SolanaSignAndSendTransaction) !== null;
}

function walletInfo(wallet: StandardWallet): WalletInfo {
	return {
		id: wallet.name,
		name: wallet.name,
		icon: wallet.icon,
		via:
			wallet.name === SolanaMobileWalletAdapterWalletName
				? "mobile_wallet_adapter"
				: "injected",
	};
}

function standardChainHeld(
	link: StandardLink,
	chain: ChainIdentifier,
): boolean {
	return link.wallet.chains.includes(chain) && signsAndSends(link.wallet);
}

function sessionAccount(
	session: WalletConnectSession,
	network: WalletNetwork,
): string | null {
	const prefix = `${network.chainId}:`;
	const account = session.accounts().find((entry) => entry.startsWith(prefix));
	return account === undefined ? null : account.slice(prefix.length);
}

function registerMobileWalletAdapter(
	app: Partial<WalletAppIdentity> | undefined,
): void {
	const location = globalThis.window?.location;
	if (mwaRegistered || location === undefined) return;
	mwaRegistered = true;
	registerMwa({
		appIdentity: {
			name: app?.name ?? location.hostname,
			uri: location.origin,
			icon: app?.icon ?? undefined,
		},
		chains: SOLANA_WALLET_CHAINS.map((entry) => entry.chain),
		chainSelector: MOBILE_WALLET_ADAPTER_CHAIN_SELECTOR,
	});
}

function requiredRpcUrl(rpcUrl: string | null): string {
	if (rpcUrl === null) throw new WalletConnectorError("wallet_unavailable");
	return rpcUrl;
}

type TransferInput = {
	rpcUrl: string;
	payer: Address;
	mint: Address;
	to: Address;
	reference: Address;
	amount: bigint;
	decimals: number;
};

async function transferTransaction(
	input: TransferInput,
	signal: AbortSignal,
): Promise<Transaction> {
	const [source] = await findAssociatedTokenPda({
		owner: input.payer,
		mint: input.mint,
		tokenProgram: TOKEN_PROGRAM_ADDRESS,
	});
	const [destination] = await findAssociatedTokenPda({
		owner: input.to,
		mint: input.mint,
		tokenProgram: TOKEN_PROGRAM_ADDRESS,
	});
	const transfer = getTransferCheckedInstruction({
		source,
		mint: input.mint,
		destination,
		authority: input.payer,
		amount: input.amount,
		decimals: input.decimals,
	});
	const { value: blockhash } = await createSolanaRpc(input.rpcUrl)
		.getLatestBlockhash({ commitment: "confirmed" })
		.send({ abortSignal: signal });
	return compileTransaction(
		pipe(
			createTransactionMessage({ version: "legacy" }),
			(message) => setTransactionMessageFeePayer(input.payer, message),
			(message) =>
				setTransactionMessageLifetimeUsingBlockhash(blockhash, message),
			(message) =>
				appendTransactionMessageInstruction(
					{
						...transfer,
						accounts: [
							...transfer.accounts,
							{ address: input.reference, role: AccountRole.READONLY },
						],
					},
					message,
				),
		),
	);
}

/** The Solana wallet entry: Wallet Standard wallets, Mobile Wallet Adapter on Android, and WalletConnect when passed. */
export function solanaWallets(
	options: SolanaWalletsOptions = {},
): StablecoinFamilyClient {
	const transport = options.walletConnect ?? null;
	let link: ConnectedLink | null = null;

	const standardWallets = (): readonly StandardWallet[] =>
		getWallets().get().filter(signsAndSends);

	const walletList = (): readonly WalletInfo[] => [
		...standardWallets().map(walletInfo),
		...(transport ? [WALLETCONNECT_WALLET] : []),
	];

	const linkFor = (session: WalletSession): ConnectedLink => {
		if (link === null || link.walletId !== session.walletId)
			throw new WalletConnectorError("wallet_unavailable");
		return link;
	};

	const connectStandard = async (
		walletId: string,
		network: WalletNetwork,
		signal: AbortSignal,
	): Promise<WalletSession> => {
		const wallet = standardWallets().find((entry) => entry.name === walletId);
		const connect = wallet ? feature(wallet, "standard:connect") : null;
		if (!wallet || connect === null)
			throw new WalletConnectorError("wallet_unavailable");
		const connecting = SOLANA_WALLET_CHAINS.find(
			(entry) => entry.caip2 === network.chainId,
		);
		if (connecting !== undefined) mwaChain = connecting.chain;
		const pending = connect.connect();
		pending.then(
			() => {
				if (signal.aborted)
					feature(wallet, "standard:disconnect")
						?.disconnect()
						.catch(() => undefined);
			},
			() => undefined,
		);
		try {
			const { accounts } = await untilAborted(pending, signal);
			const [account] = accounts;
			if (account === undefined)
				throw new WalletConnectorError("wallet_unavailable");
			link = {
				kind: "standard",
				walletId,
				wallet,
				account,
				listeners: new Set(),
			};
			return { walletId, account: account.address, chainId: network.chainId };
		} catch (error) {
			if (signal.aborted || error instanceof WalletConnectorError) throw error;
			const failure = walletFailure(error);
			throw connectorError(
				isRejection(failure) ? "user_rejected" : "wallet_unavailable",
				failure,
			);
		}
	};

	const connector: WalletConnector = {
		family: "solana",
		discover: (onChange) => {
			registerMobileWalletAdapter(options.app);
			const wallets = getWallets();
			const notify = () => onChange(walletList());
			const stops = [
				wallets.on("register", notify),
				wallets.on("unregister", notify),
			];
			notify();
			return () => {
				for (const stop of stops) stop();
			};
		},
		connect: async (input, signal) => {
			signal.throwIfAborted();
			if (input.walletId !== WALLETCONNECT_WALLET.id)
				return connectStandard(input.walletId, input.network, signal);
			if (transport === null || input.walletConnectProjectId === null)
				throw new WalletConnectorError("wallet_unavailable");
			const session = await transport.connect(
				{
					projectId: input.walletConnectProjectId,
					network: input.network,
					namespaces: {
						[SOLANA_NAMESPACE]: {
							chains: [input.network.chainId],
							methods: [WALLETCONNECT_METHOD],
							events: [],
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
						emit({ type: "network", chainId: caip2Of(value) });
					if (event.name === "accountsChanged")
						emit({
							type: "account",
							account: value.split(":").at(-1) ?? value,
						});
				});
			} else {
				const events = feature(current.wallet, "standard:events");
				stop =
					events?.on("change", ({ accounts, chains }) => {
						if (accounts !== undefined) {
							const [account] = accounts;
							if (account === undefined) return emit({ type: "ended" });
							current.account = account;
							emit({ type: "account", account: account.address });
						}
						const [chain] = chains ?? [];
						if (chain !== undefined)
							emit({ type: "network", chainId: caip2Of(chain) });
					}) ?? (() => undefined);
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
				if (sessionAccount(current.session, network) === null)
					throw new WalletConnectorError("network_not_supported");
				return;
			}
			if (!standardChainHeld(current, pinnedChain(network).chain))
				throw new WalletConnectorError("network_not_supported");
		},
		send: async (input, signal) => {
			signal.throwIfAborted();
			const current = linkFor(input.session);
			let handed = false;
			try {
				const pinned = pinnedChain(input.network);
				const transfer = {
					rpcUrl: requiredRpcUrl(
						options.rpcUrls?.[pinned.caip2] ?? pinned.rpcUrl,
					),
					mint: tokenMint(input.network, input.assetId),
					to: solanaAddress(input.to),
					reference: referenceKey(input.paymentUri),
					amount: baseUnits(input.amount),
					decimals: input.decimals,
				};
				if (current.kind === "walletconnect") {
					const from = sessionAccount(current.session, input.network);
					if (from === null)
						throw new WalletConnectorError("network_not_supported");
					const transaction = await transferTransaction(
						{ ...transfer, payer: solanaAddress(from) },
						signal,
					);
					if (sessionAccount(current.session, input.network) === null)
						throw new WalletConnectorError("network_not_supported");
					handed = true;
					const txId = await current.session.request(
						{
							chain: input.network.chainId,
							method: WALLETCONNECT_METHOD,
							params: {
								transaction: getBase64EncodedWireTransaction(transaction),
							},
							resultField: "signature",
						},
						signal,
					);
					return { txId };
				}
				if (!standardChainHeld(current, pinned.chain))
					throw new WalletConnectorError("network_not_supported");
				const transaction = await transferTransaction(
					{ ...transfer, payer: solanaAddress(current.account.address) },
					signal,
				);
				const signAndSend = feature(
					current.wallet,
					SolanaSignAndSendTransaction,
				);
				if (signAndSend === null || !standardChainHeld(current, pinned.chain))
					throw new WalletConnectorError("network_not_supported");
				handed = true;
				const [output] = await untilAborted(
					signAndSend.signAndSendTransaction({
						account: current.account,
						chain: pinned.chain,
						transaction: new Uint8Array(
							getTransactionEncoder().encode(transaction),
						),
					}),
					signal,
				);
				if (output === undefined)
					throw new WalletConnectorError("outcome_unknown");
				return { txId: getBase58Decoder().decode(output.signature) };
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
			else await feature(current.wallet, "standard:disconnect")?.disconnect();
		},
		appLink: ({ walletId }) =>
			link?.kind === "walletconnect" && link.walletId === walletId
				? link.session.appLink
				: null,
	};

	return {
		family: "solana",
		connector,
		deepLinks: ({ url }): readonly WalletDeepLink[] => [
			{
				walletId: "app.phantom",
				name: "Phantom",
				href: PHANTOM_BROWSE_LINK.replace(
					"{url}",
					encodeURIComponent(url),
				).replace("{ref}", encodeURIComponent(new URL(url).origin)),
			},
		],
		explorerTxUrl: ({ template, txId }) => explorerTxUrl(template, txId),
	};
}

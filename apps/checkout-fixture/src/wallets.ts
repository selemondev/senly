import type {
	StablecoinFamilyClient,
	WalletConnectRequest,
	WalletConnectTransport,
} from "@senly/billing-core";
import {
	simulatedConnector,
	simulatedWalletConnect,
} from "@senly/billing-core/test-support";
import {
	announceEip1193,
	type SimulatedEip1193,
	SimulatedProviderError,
	simulatedEip1193,
} from "@senly/billing-core/test-support/eip1193";
import { evmWallets } from "@senly/billing-core/wallets/evm";
import { tronWallets } from "@senly/billing-core/wallets/tron";
import { walletConnect } from "@senly/billing-core/wallets/walletconnect";

import solflareIcon from "../../docs/src/components/ui-page/wallet-icons/solflare.svg?inline";
import { ANVIL_SENDER, type AnvilParam, anvilRpc } from "./anvil";
import { BASE_USDC } from "./demo-transport";
import { announceServerTronLink } from "./tronlink";

const ICON =
	"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=";

const SIMULATED_WALLETS = [
	{ name: "MetaMask", rdns: "io.metamask" },
	{ name: "Rabby", rdns: "io.rabby" },
	{ name: "Coinbase Wallet", rdns: "com.coinbase.wallet" },
] as const;

const BASE_CHAIN_ID = 8453;
const POLYGON_CHAIN_ID = 137;
const LOW_BALANCE =
	new URLSearchParams(window.location.search).get("balance") === "low";

export const balanceProps = LOW_BALANCE
	? {
			checkWalletBalance: true,
			fundingLinks: { base: { USDC: "https://example.com/fund" } },
		}
	: {};

export type FixtureSendFailure = "throw" | "abort";

export type FixtureWalletLog = {
	walletRequests: string[];
	walletConnectRequests: string[];
	walletConnectProjectIds: string[];
	walletConnectDisconnects: () => number;
	walletConnectOpenWatches: () => number;
	openWalletListeners: () => number;
};

export type FixtureWallets = {
	wallets: readonly StablecoinFamilyClient[];
	log: FixtureWalletLog;
};

function sendFailure(value: string | null): FixtureSendFailure | null {
	if (value === "throw" || value === "abort") return value;
	return null;
}

function sendThrough(failure: FixtureSendFailure | null) {
	return async (
		method: string,
		params: readonly AnvilParam[],
	): Promise<string> => {
		if (method === "eth_sendTransaction") {
			if (failure === "throw")
				throw new SimulatedProviderError(-32603, "Internal JSON-RPC error.");
			if (failure === "abort")
				throw new DOMException("The request was aborted.", "AbortError");
		}
		return anvilRpc<string>(method, params);
	};
}

function simulatedWalletConnectOnAnvil(
	log: FixtureWalletLog,
	failure: FixtureSendFailure | null,
	holdPairing: boolean,
): WalletConnectTransport {
	const simulated = simulatedWalletConnect({
		account: ANVIL_SENDER,
		links: [
			{
				walletId: "com.trustwallet",
				name: "Trust Wallet",
				href: "https://link.trustwallet.com/wc?uri=wc%3Asimulated",
			},
		],
	});
	if (holdPairing) simulated.gate.hold();
	const send = sendThrough(failure);
	log.walletConnectDisconnects = () => simulated.disconnects;
	log.walletConnectOpenWatches = () => simulated.openWatches;
	return {
		async connect(input, onPairing, signal) {
			log.walletConnectProjectIds.push(input.projectId);
			const session = await simulated.connect(input, onPairing, signal);
			return {
				walletId: session.walletId,
				account: session.account,
				chainId: session.chainId,
				appLink: session.appLink,
				accounts: () => session.accounts(),
				watch: (onEvent) => session.watch(onEvent),
				disconnect: () => session.disconnect(),
				request(request: WalletConnectRequest) {
					log.walletConnectRequests.push(request.method);
					return send(request.method, [request.params].flat());
				},
			};
		},
	};
}

function announceSimulatedWallets(
	count: number,
	chainId: number,
	log: FixtureWalletLog,
	failure: FixtureSendFailure | null,
): readonly SimulatedEip1193[] {
	const send = sendThrough(failure);
	const wallets = SIMULATED_WALLETS.slice(0, count).map((wallet) => {
		const simulated = simulatedEip1193({
			account: ANVIL_SENDER,
			chainId,
			knownChains: [chainId, BASE_CHAIN_ID, POLYGON_CHAIN_ID],
			rpcChainId: chainId,
			rpc: (method, params) => {
				log.walletRequests.push(method);
				if (LOW_BALANCE && method === "eth_call") {
					const [call] = params;
					if (
						simulated.chainId !== BASE_CHAIN_ID ||
						!(call instanceof Object) ||
						call.to?.toLowerCase() !== BASE_USDC ||
						call.data !==
							`0x70a08231${ANVIL_SENDER.slice(2).toLowerCase().padStart(64, "0")}`
					)
						return Promise.resolve("0x");
					return Promise.resolve(
						`0x${6_000_000n.toString(16).padStart(64, "0")}`,
					);
				}
				return send(method, params);
			},
		});
		return { wallet, simulated };
	});
	const announce = () => {
		for (const { wallet, simulated } of wallets) {
			announceEip1193(simulated.provider, {
				uuid: wallet.rdns,
				name: wallet.name,
				icon: ICON,
				rdns: wallet.rdns,
			});
		}
	};
	window.addEventListener("eip6963:requestProvider", announce);
	announce();
	return wallets.map(({ simulated }) => simulated);
}

export function createFixtureWallets(search: string): FixtureWallets {
	const params = new URLSearchParams(search);
	const log: FixtureWalletLog = {
		walletRequests: [],
		walletConnectRequests: [],
		walletConnectProjectIds: [],
		walletConnectDisconnects: () => 0,
		walletConnectOpenWatches: () => 0,
		openWalletListeners: () => 0,
	};
	if (params.get("wallets") === "none") return { wallets: [], log };
	if (params.get("wallets") === "colors") {
		const connector = simulatedConnector({
			family: "solana",
			wallets: [
				{
					id: "solflare",
					name: "Solflare",
					icon: solflareIcon,
					via: "injected",
				},
				{
					id: "sample",
					name: "Sample",
					icon:
						"data:image/svg+xml," +
						encodeURIComponent(
							'<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="16" fill="#00bb66"/></svg>',
						),
					via: "injected",
				},
			],
		});
		connector.gates.connect.hold();
		return { wallets: [{ family: connector.family, connector }], log };
	}
	if (params.get("tron") === "nile") {
		announceServerTronLink(log);
		return { wallets: [tronWallets()], log };
	}

	const failure = sendFailure(params.get("send"));
	const injected = Math.min(
		Number(params.get("injected") ?? "0") || 0,
		SIMULATED_WALLETS.length,
	);
	const providers = announceSimulatedWallets(
		injected,
		Number(params.get("chain") ?? BASE_CHAIN_ID) || BASE_CHAIN_ID,
		log,
		failure,
	);
	log.openWalletListeners = () =>
		providers.reduce((sum, provider) => sum + provider.openListeners, 0);

	const wc =
		params.get("walletconnect") === "simulated"
			? simulatedWalletConnectOnAnvil(
					log,
					failure,
					params.get("pairing") === "hold",
				)
			: walletConnect();
	return { wallets: [evmWallets({ walletConnect: wc })], log };
}

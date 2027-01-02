import {
	createCheckoutClient,
	type CheckoutClient,
	type CheckoutPaymentOption,
	type CheckoutSessionTotals,
	type CheckoutTransport,
	type MobileMoneyAttemptView,
	type StablecoinAttemptStage,
	type StablecoinAttemptView,
	type StablecoinFamilyClient,
	type StablecoinNetworkOption,
	type WalletConnector,
	type WalletInfo,
} from "@senly/react";

import { landingPrices, type LandingCurrency } from "../../lib/landing-prices";
import COINBASE_ICON from "./wallet-icons/coinbase-wallet.svg?inline";
import METAMASK_ICON from "./wallet-icons/metamask.svg?inline";
import PHANTOM_ICON from "./wallet-icons/phantom.svg?inline";
import RABBY_ICON from "./wallet-icons/rabby.svg?inline";
import SOLFLARE_ICON from "./wallet-icons/solflare.svg?inline";

const DEMO_ADDRESS = "0x7A3f9C2e5B8d41E6a0F4c9D2b7E15a8C3d6F0b94";
const DEMO_SOLANA_ADDRESS = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const DEMO_TX =
	"0x9c4e2a7f1b8d3e6c5a0f9b2d7e4c1a8f3b6d9e2c5a8f1b4d7e0c3a6f9b2d5e8c";
const DEMO_SOLANA_TX =
	"5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW";
const RESERVATION = 4213;
const EXPIRES_MS = 15 * 60_000;
const MANUAL_SEND_MS = 20_000;
const DETECTED_MS = 1_500;
const CONFIRMING_MS = 3_000;
const CONNECT_MS = 900;
const SEND_MS = 1_200;
const MOBILE_MONEY_MS = 2_500;
const MOBILE_MONEY_RECEIPT = "SKI7F3K2QX";

const WALLETCONNECT_ICON =
	"data:image/svg+xml;base64,PHN2ZyBmaWxsPSJub25lIiBoZWlnaHQ9IjMzMiIgdmlld0JveD0iMCAwIDQ4MCAzMzIiIHdpZHRoPSI0ODAiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHBhdGggZD0ibTEyNi42MTMgOTMuOTg0MmM2Mi42MjItNjEuMzEyMyAxNjQuMTUyLTYxLjMxMjMgMjI2Ljc3NSAwbDcuNTM2IDcuMzc4OGMzLjEzMSAzLjA2NiAzLjEzMSA4LjAzNiAwIDExLjEwMmwtMjUuNzgxIDI1LjI0MmMtMS41NjYgMS41MzMtNC4xMDQgMS41MzMtNS42NyAwbC0xMC4zNzEtMTAuMTU0Yy00My42ODctNDIuNzczNC0xMTQuNTE3LTQyLjc3MzQtMTU4LjIwNCAwbC0xMS4xMDcgMTAuODc0Yy0xLjU2NSAxLjUzMy00LjEwMyAxLjUzMy01LjY2OSAwbC0yNS43ODEtMjUuMjQyYy0zLjEzMi0zLjA2Ni0zLjEzMi04LjAzNiAwLTExLjEwMnptMjgwLjA5MyA1Mi4yMDM4IDIyLjk0NiAyMi40NjVjMy4xMzEgMy4wNjYgMy4xMzEgOC4wMzYgMCAxMS4xMDJsLTEwMy40NjMgMTAxLjMwMWMtMy4xMzEgMy4wNjUtOC4yMDggMy4wNjUtMTEuMzM5IDBsLTczLjQzMi03MS44OTZjLS43ODMtLjc2Ny0yLjA1Mi0uNzY3LTIuODM1IDBsLTczLjQzIDcxLjg5NmMtMy4xMzEgMy4wNjUtOC4yMDggMy4wNjUtMTEuMzM5IDBsLTEwMy40NjU3LTEwMS4zMDJjLTMuMTMxMS0zLjA2Ni0zLjEzMTEtOC4wMzYgMC0xMS4xMDJsMjIuOTQ1Ni0yMi40NjZjMy4xMzExLTMuMDY1IDguMjA3Ny0zLjA2NSAxMS4zMzg4IDBsNzMuNDMzMyA3MS44OTdjLjc4Mi43NjcgMi4wNTEuNzY3IDIuODM0IDBsNzMuNDI5LTcxLjg5N2MzLjEzMS0zLjA2NSA4LjIwOC0zLjA2NSAxMS4zMzkgMGw3My40MzMgNzEuODk3Yy43ODMuNzY3IDIuMDUyLjc2NyAyLjgzNSAwbDczLjQzMS03MS44OTVjMy4xMzItMy4wNjYgOC4yMDgtMy4wNjYgMTEuMzM5IDB6IiBmaWxsPSIjMzM5NmZmIi8+PC9zdmc+";

function evmNetwork(
	id: string,
	chainId: string,
	name: string,
	feeAsset: string,
	explorerName: string,
	explorerHost: string,
	usdt: boolean,
): StablecoinNetworkOption {
	return {
		id,
		family: "evm",
		chainId,
		name,
		feeAsset,
		explorerName,
		explorerTxUrl: `https://${explorerHost}/tx/{tx}`,
		expectedWaitSeconds: 30,
		paymentUriVerified: false,
		assets: usdt
			? [
					{ symbol: "USDC", assetId: `${id}:usdc`, decimals: 6 },
					{ symbol: "USDT", assetId: `${id}:usdt`, decimals: 6 },
				]
			: [{ symbol: "USDC", assetId: `${id}:usdc`, decimals: 6 }],
		walletConnectProjectId: "demo",
	};
}

const SOLANA_NETWORK: StablecoinNetworkOption = {
	id: "solana",
	family: "solana",
	chainId: "solana:mainnet",
	name: "Solana",
	feeAsset: "SOL",
	explorerName: "Solscan",
	explorerTxUrl: "https://solscan.io/tx/{tx}",
	expectedWaitSeconds: 30,
	paymentUriVerified: false,
	assets: [
		{ symbol: "USDC", assetId: "solana:usdc", decimals: 6 },
		{ symbol: "USDT", assetId: "solana:usdt", decimals: 6 },
	],
	walletConnectProjectId: "demo",
};

function optionsFor(currency: DemoCurrency): readonly CheckoutPaymentOption[] {
	return [
		currency === "KES"
			? {
					type: "mobile_money",
					currency: "KES",
					networks: [{ id: "mpesa", name: "M-Pesa" }],
				}
			: { type: "hosted", id: "card", label: "Card", currency },
		{
			type: "stablecoin",
			currency: "USD",
			networks: [
				evmNetwork(
					"base",
					"8453",
					"Base",
					"ETH",
					"Basescan",
					"basescan.org",
					false,
				),
				evmNetwork(
					"ethereum",
					"1",
					"Ethereum",
					"ETH",
					"Etherscan",
					"etherscan.io",
					true,
				),
				evmNetwork(
					"polygon",
					"137",
					"Polygon",
					"POL",
					"Polygonscan",
					"polygonscan.com",
					false,
				),
				evmNetwork(
					"arbitrum",
					"42161",
					"Arbitrum",
					"ETH",
					"Arbiscan",
					"arbiscan.io",
					false,
				),
				evmNetwork(
					"optimism",
					"10",
					"Optimism",
					"ETH",
					"Optimistic Etherscan",
					"optimistic.etherscan.io",
					false,
				),
				SOLANA_NETWORK,
			],
		},
	];
}
function delay(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(signal.reason);
			return;
		}
		const timer = setTimeout(resolve, ms);
		signal?.addEventListener(
			"abort",
			() => {
				clearTimeout(timer);
				reject(signal.reason);
			},
			{ once: true },
		);
	});
}

export type DemoCurrency = LandingCurrency;

export const DEMO_PLAN_PRICE = "price_acme_pro";
export const DEMO_SEAT_PRICE = "price_extra_seat";

function demoTotals(
	currency: DemoCurrency,
	discounted: boolean,
): CheckoutSessionTotals {
	const prices = landingPrices(currency);
	const subtotal = prices.plan + prices.seats;
	const discount = discounted ? prices.discount : 0;
	return {
		currency,
		subtotal,
		discount,
		tax: 0,
		total: subtotal - discount,
		lineItems: [
			{
				priceId: DEMO_PLAN_PRICE,
				description: "Acme Pro",
				quantity: 1,
				unitAmount: prices.plan,
				amount: prices.plan,
			},
			{
				priceId: DEMO_SEAT_PRICE,
				description: "Extra seat",
				quantity: 2,
				unitAmount: prices.seats / 2,
				amount: prices.seats,
			},
		],
	};
}

export interface DemoCheckout {
	client: CheckoutClient;
	wallets: readonly StablecoinFamilyClient[];
}

export function createDemoCheckout(input: {
	currency: DemoCurrency;
	primary?: DemoCurrency;
	discounted: boolean;
}): DemoCheckout {
	let attempt: StablecoinAttemptView | null = null;
	let mobileMoney: { view: MobileMoneyAttemptView; startedAt: number } | null =
		null;
	let sentAt: number | null = null;
	let manualTimer: number | undefined;
	let currency: DemoCurrency = input.currency;
	const primary = input.primary ?? input.currency;
	const options = optionsFor(primary);

	function markSent(txId: string) {
		if (!attempt || sentAt !== null) return;
		sentAt = Date.now();
		attempt = { ...attempt, txId };
		clearTimeout(manualTimer);
	}

	function stageAt(now: number): StablecoinAttemptStage {
		if (sentAt === null) return "awaiting_transfer";
		const elapsed = now - sentAt;
		if (elapsed < DETECTED_MS) return "awaiting_transfer";
		if (elapsed < DETECTED_MS + CONFIRMING_MS) return "detected";
		if (elapsed < DETECTED_MS + CONFIRMING_MS * 2) return "confirming";
		return "succeeded";
	}

	const transport: CheckoutTransport = {
		async paymentOptions() {
			return {
				currency,
				options,
				totals: demoTotals(currency, input.discounted),
			};
		},
		async switchCurrency(next) {
			currency = next === "USD" ? "USD" : primary;
			return demoTotals(currency, input.discounted);
		},
		async pay({ selection }) {
			if ("type" in selection && selection.type === "hosted")
				return { nextAction: { type: "complete" } };
			if (!("type" in selection) || selection.type === "mobile_money") {
				attempt = null;
				mobileMoney = {
					view: {
						type: "mobile_money",
						id: `att_demo_${Date.now()}`,
						stage: "awaiting_approval",
						network: "type" in selection ? selection.network : "mpesa",
						reference: null,
						expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
						serverTime: new Date().toISOString(),
					},
					startedAt: Date.now(),
				};
				return { nextAction: { type: "approve_on_phone" } };
			}
			if (selection.type !== "stablecoin")
				return {
					nextAction: {
						type: "failed",
						message: "Select mobile money or a stablecoin for this demo.",
					},
				};
			const solana = selection.network === SOLANA_NETWORK.id;
			const now = Date.now();
			const usdCents = demoTotals("USD", input.discounted).total;
			const amount = String(usdCents * 10_000 + RESERVATION);
			sentAt = null;
			mobileMoney = null;
			clearTimeout(manualTimer);
			attempt = {
				type: "stablecoin",
				id: `att_demo_${now}`,
				stage: "awaiting_transfer",
				network: selection.network,
				asset: selection.asset,
				amount,
				remaining: amount,
				decimals: 6,
				address: solana ? DEMO_SOLANA_ADDRESS : DEMO_ADDRESS,
				paymentUri: null,
				expiresAt: new Date(now + EXPIRES_MS).toISOString(),
				serverTime: new Date(now).toISOString(),
				txId: null,
				networkDelayed: false,
			};
			if (selection.channel === "manual") {
				manualTimer = window.setTimeout(
					() => markSent(solana ? DEMO_SOLANA_TX : DEMO_TX),
					MANUAL_SEND_MS,
				);
			}
			return { nextAction: { type: "send_transfer", attempt } };
		},
		async attempt() {
			if (mobileMoney) {
				return Date.now() - mobileMoney.startedAt < MOBILE_MONEY_MS
					? { ...mobileMoney.view, serverTime: new Date().toISOString() }
					: {
							...mobileMoney.view,
							stage: "succeeded",
							reference: MOBILE_MONEY_RECEIPT,
							expiresAt: null,
							serverTime: new Date().toISOString(),
						};
			}
			if (!attempt) return null;
			const now = Date.now();
			const stage = stageAt(now);
			return {
				...attempt,
				stage,
				remaining: stage === "awaiting_transfer" ? attempt.amount : "0",
				serverTime: new Date(now).toISOString(),
			};
		},
		async reportTransaction() {},
	};

	function wallet(id: string, name: string, icon: string): WalletInfo {
		return { id, name, icon, via: "injected" };
	}
	const walletConnect: WalletInfo = {
		id: "walletconnect",
		name: "WalletConnect",
		icon: WALLETCONNECT_ICON,
		via: "walletconnect",
	};

	function demoConnector(
		family: "evm" | "solana",
		wallets: readonly WalletInfo[],
		account: string,
		txId: string,
	): WalletConnector {
		return {
			family,
			discover(onChange) {
				onChange(wallets);
				return () => {};
			},
			async connect(input, signal) {
				if (input.walletId === walletConnect.id) {
					input.onPairing?.({
						uri: "wc:7f6e4d2c1b0a9f8e7d6c5b4a3f2e1d0c@2?relay-protocol=irn&symKey=demo",
						links: [],
					});
				}
				await delay(CONNECT_MS, signal);
				return {
					walletId: input.walletId,
					account,
					chainId: input.network.chainId,
				};
			},
			watch() {
				return () => {};
			},
			async ensureNetwork() {},
			async send(_input, signal) {
				await delay(SEND_MS, signal);
				markSent(txId);
				return { txId };
			},
			async disconnect() {},
		};
	}

	const evm = demoConnector(
		"evm",
		[
			wallet("metamask", "MetaMask", METAMASK_ICON),
			wallet("coinbase", "Coinbase Wallet", COINBASE_ICON),
			wallet("rabby", "Rabby", RABBY_ICON),
			walletConnect,
		],
		"0x52bF4e1C7a9D03e6B8c2F15aD4E7093b6C1f8A2d",
		DEMO_TX,
	);
	const solanaConnector = demoConnector(
		"solana",
		[
			wallet("phantom", "Phantom", PHANTOM_ICON),
			wallet("solflare", "Solflare", SOLFLARE_ICON),
		],
		"9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
		DEMO_SOLANA_TX,
	);

	return {
		client: createCheckoutClient({
			transport,
			initialPaymentOptions: {
				currency,
				options,
				totals: demoTotals(currency, input.discounted),
			},
		}),
		wallets: [
			{ family: "evm", connector: evm },
			{ family: "solana", connector: solanaConnector },
		],
	};
}

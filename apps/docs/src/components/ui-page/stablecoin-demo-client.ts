import {
	createCheckoutClient,
	type CheckoutClient,
	type CheckoutPaymentOption,
	type CheckoutTransport,
	type StablecoinAttemptStage,
	type StablecoinAttemptView,
	type StablecoinFamilyClient,
	type StablecoinNetworkOption,
	type WalletConnector,
	type WalletInfo,
} from "@senly/react";

const DEMO_ADDRESS = "0x7A3f9C2e5B8d41E6a0F4c9D2b7E15a8C3d6F0b94";
const DEMO_TX =
	"0x9c4e2a7f1b8d3e6c5a0f9b2d7e4c1a8f3b6d9e2c5a8f1b4d7e0c3a6f9b2d5e8c";
const RESERVATION = 4213;
const EXPIRES_MS = 15 * 60_000;
const MANUAL_SEND_MS = 20_000;
const DETECTED_MS = 1_500;
const CONFIRMING_MS = 3_000;
const CONNECT_MS = 900;
const SEND_MS = 1_200;

const WALLET_ICON =
	"data:image/svg+xml;utf8," +
	encodeURIComponent(
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#27272a"/><rect x="8" y="10" width="16" height="12" rx="3" fill="none" stroke="#fafafa" stroke-width="2"/><circle cx="20" cy="16" r="1.5" fill="#fafafa"/></svg>',
	);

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

const OPTIONS: readonly CheckoutPaymentOption[] = [
	{
		type: "mobile_money",
		currency: "KES",
		networks: [{ id: "mpesa", name: "M-Pesa" }],
	},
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
		],
	},
];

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

export function createDemoCheckout(getAmountCents: () => number = () => 1150): {
	client: CheckoutClient;
	wallets: readonly StablecoinFamilyClient[];
} {
	let attempt: StablecoinAttemptView | null = null;
	let sentAt: number | null = null;
	let manualTimer: number | undefined;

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
			return OPTIONS;
		},
		async switchCurrency() {},
		async pay({ selection }) {
			if (selection.type === "mobile_money") {
				return { nextAction: { type: "approve_on_phone" } };
			}
			const now = Date.now();
			const amount = String(getAmountCents() * 10_000 + RESERVATION);
			sentAt = null;
			clearTimeout(manualTimer);
			attempt = {
				id: `att_demo_${now}`,
				stage: "awaiting_transfer",
				network: selection.network,
				asset: selection.asset,
				amount,
				remaining: amount,
				decimals: 6,
				address: DEMO_ADDRESS,
				paymentUri: null,
				expiresAt: new Date(now + EXPIRES_MS).toISOString(),
				serverTime: new Date(now).toISOString(),
				txId: null,
				networkDelayed: false,
			};
			if (selection.channel === "manual") {
				manualTimer = window.setTimeout(
					() => markSent(DEMO_TX),
					MANUAL_SEND_MS,
				);
			}
			return { nextAction: { type: "send_transfer", attempt } };
		},
		async attempt() {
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
		async reportTransaction({ txId }) {
			markSent(txId);
		},
	};

	const injected: WalletInfo = {
		id: "demo-wallet",
		name: "Demo Wallet",
		icon: WALLET_ICON,
		via: "injected",
	};
	const walletConnect: WalletInfo = {
		id: "walletconnect",
		name: "WalletConnect",
		icon: null,
		via: "walletconnect",
	};

	const connector: WalletConnector = {
		family: "evm",
		discover(onChange) {
			onChange([injected, walletConnect]);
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
				account: "0x52bF4e1C7a9D03e6B8c2F15aD4E7093b6C1f8A2d",
				chainId: input.network.chainId,
			};
		},
		watch() {
			return () => {};
		},
		async ensureNetwork() {},
		async send(_input, signal) {
			await delay(SEND_MS, signal);
			markSent(DEMO_TX);
			return { txId: DEMO_TX };
		},
		async disconnect() {},
	};

	return {
		client: createCheckoutClient({ transport }),
		wallets: [{ family: "evm", connector }],
	};
}

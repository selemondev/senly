import {
	type CheckoutAttemptView,
	type CheckoutClient,
	type CheckoutPaymentOption,
	type CheckoutSessionTotals,
	type CheckoutTransport,
	createCheckoutClient,
	type StablecoinAttemptView,
} from "@senly/billing-core";

import { transferLanded } from "./anvil";
import type { FixtureWalletLog } from "./wallets";

export const FIXTURE_WALLETCONNECT_PROJECT_ID = "senly-fixture-project";
export const BASE_USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

export type FixtureInvoice = {
	currency: "KES" | "USD";
	amount: number;
	phone?: string | undefined;
};

const BASE_ADDRESS = "0x8ba1f109551bD432803012645Ac136ddd64DBA72";

function receiveAddress(family: string): string {
	switch (family) {
		case "solana":
			return "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
		case "tron":
			return "TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE";
		default:
			return BASE_ADDRESS;
	}
}

function evmNetwork(
	id: string,
	chainId: string,
	name: string,
	feeAsset: string,
	explorer: { name: string; host: string },
	expectedWaitSeconds: number,
	assets: { symbol: string; contract: string }[],
	walletConnectProjectId: string | null,
) {
	return {
		id,
		family: "evm" as const,
		chainId,
		name,
		feeAsset,
		explorerName: explorer.name,
		explorerTxUrl: `https://${explorer.host}/tx/{tx}`,
		expectedWaitSeconds,
		paymentUriVerified: false,
		assets: assets.map(({ symbol, contract }) => ({
			symbol,
			assetId: `eip155:${chainId}/erc20:${contract}`,
			decimals: 6,
		})),
		walletConnectProjectId,
	};
}

type StablecoinOption = Extract<CheckoutPaymentOption, { type: "stablecoin" }>;

const STABLECOIN_OPTION: StablecoinOption = {
	type: "stablecoin",
	currency: "USD",
	networks: [
		evmNetwork(
			"base",
			"8453",
			"Base",
			"ETH",
			{ name: "Basescan", host: "basescan.org" },
			20,
			[{ symbol: "USDC", contract: BASE_USDC }],
			FIXTURE_WALLETCONNECT_PROJECT_ID,
		),
		evmNetwork(
			"polygon",
			"137",
			"Polygon",
			"POL",
			{ name: "Polygonscan", host: "polygonscan.com" },
			30,
			[
				{
					symbol: "USDC",
					contract: "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359",
				},
			],
			null,
		),
		evmNetwork(
			"ethereum",
			"1",
			"Ethereum",
			"ETH",
			{ name: "Etherscan", host: "etherscan.io" },
			900,
			[
				{
					symbol: "USDC",
					contract: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
				},
				{
					symbol: "USDT",
					contract: "0xdac17f958d2ee523a2206206994597c13d831ec7",
				},
			],
			FIXTURE_WALLETCONNECT_PROJECT_ID,
		),
		evmNetwork(
			"arbitrum",
			"42161",
			"Arbitrum",
			"ETH",
			{ name: "Arbiscan", host: "arbiscan.io" },
			20,
			[
				{
					symbol: "USDC",
					contract: "0xaf88d065e77c8cc2239327c5edb3a432268e5831",
				},
			],
			FIXTURE_WALLETCONNECT_PROJECT_ID,
		),
		evmNetwork(
			"optimism",
			"10",
			"Optimism",
			"ETH",
			{ name: "Optimism Etherscan", host: "optimistic.etherscan.io" },
			20,
			[
				{
					symbol: "USDC",
					contract: "0x0b2c639c533813f4aa9d7837caf62653d097ff85",
				},
			],
			FIXTURE_WALLETCONNECT_PROJECT_ID,
		),
		{
			id: "solana",
			family: "solana",
			chainId: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
			name: "Solana",
			feeAsset: "SOL",
			explorerName: "Solana Explorer",
			explorerTxUrl: "https://explorer.solana.com/tx/{tx}",
			expectedWaitSeconds: 15,
			paymentUriVerified: false,
			assets: [
				{
					symbol: "USDC",
					assetId:
						"solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
					decimals: 6,
				},
				{
					symbol: "USDT",
					assetId:
						"solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
					decimals: 6,
				},
			],
			walletConnectProjectId: null,
		},
		{
			id: "tron",
			family: "tron",
			chainId: "tron:728126428",
			name: "Tron",
			feeAsset: "TRX",
			explorerName: "Tronscan",
			explorerTxUrl: "https://tronscan.org/#/transaction/{tx}",
			expectedWaitSeconds: 60,
			paymentUriVerified: false,
			assets: [
				{
					symbol: "USDT",
					assetId: "tron:728126428/trc20:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
					decimals: 6,
				},
			],
			walletConnectProjectId: null,
		},
	],
};

const MOBILE_OPTION: CheckoutPaymentOption = {
	type: "mobile_money",
	currency: "KES",
	networks: [{ id: "mpesa", name: "M-PESA" }],
};

const card = { type: "card", name: "Card" };
const mobileMoney = { type: "mobile_money", name: "Mobile money" };
const bankTransfer = { type: "bank_transfer", name: "Bank transfer" };
const opay = { type: "opay", name: "OPay" };
const ussd = { type: "ussd", name: "USSD" };

function hosted(
	currency: "KES" | "USD" | "NGN",
	name: "Paystack" | "Stripe" | "Bachs" | "Flutterwave",
	first: { type: string; name: string },
	...others: { type: string; name: string }[]
): CheckoutPaymentOption {
	return {
		type: "hosted",
		id: `demo-${first.type}`,
		label: others.length ? name : first.name,
		currency,
		provider: {
			id: name.toLowerCase(),
			name,
			methods: [first, ...others],
		},
	};
}

function demoOptions(
	params: URLSearchParams,
	stablecoin: StablecoinOption,
): readonly CheckoutPaymentOption[] {
	const provider = params.get("provider");
	const scenario = params.get("scenario");
	switch (scenario) {
		case "kes-only":
		case "renewal":
			return [MOBILE_OPTION];
		case "card-only":
		case "card-stablecoins": {
			const name =
				provider === "paystack"
					? "Paystack"
					: provider === "flutterwave"
						? "Flutterwave"
						: provider === "bachs"
							? "Bachs"
							: "Stripe";
			const option = hosted("USD", name, card);
			return scenario === "card-only" ? [option] : [option, stablecoin];
		}
		case "stablecoins": {
			const family = params.get("family");
			if (family !== "solana" && family !== "evm" && family !== "tron")
				return [stablecoin];
			return [
				{
					...stablecoin,
					networks: stablecoin.networks.filter(
						(network) => network.family === family,
					),
				},
			];
		}
		case "daraja-card": {
			const name = provider === "flutterwave" ? "Flutterwave" : "Paystack";
			const options = [MOBILE_OPTION, hosted("KES", name, card)];
			return params.has("stablecoins") ? [...options, stablecoin] : options;
		}
		case "hosted":
		case "hosted-return":
			return [
				MOBILE_OPTION,
				{ type: "hosted", id: "demo-card", label: "Card", currency: "KES" },
			];
		case "paystack-methods":
			return [
				hosted("KES", "Paystack", card),
				hosted("KES", "Paystack", mobileMoney),
			];
		case "paystack-grouped":
			return [hosted("KES", "Paystack", card, mobileMoney)];
		case "flutterwave-methods":
			return [
				hosted("KES", "Flutterwave", card),
				hosted("KES", "Flutterwave", { ...mobileMoney, name: "M-PESA" }),
			];
		case "bachs-methods":
			return [hosted("NGN", "Bachs", card, bankTransfer, opay)];
		case "nigeria":
			return [
				hosted("NGN", "Paystack", card),
				hosted("NGN", "Bachs", bankTransfer, opay),
				hosted("NGN", "Flutterwave", ussd),
			];
		default:
			return [MOBILE_OPTION, stablecoin];
	}
}

const DEMO_TOTALS = new Map<string, CheckoutSessionTotals>([
	[
		"KES",
		{
			currency: "KES",
			subtotal: 150_000,
			discount: 0,
			tax: 0,
			total: 150_000,
			lineItems: [
				{
					description: "Pro Plan",
					quantity: 1,
					unitAmount: 150_000,
					amount: 150_000,
				},
			],
		},
	],
	[
		"NGN",
		{
			currency: "NGN",
			subtotal: 100_000,
			discount: 0,
			tax: 0,
			total: 100_000,
			lineItems: [
				{
					description: "Pro Plan",
					quantity: 1,
					unitAmount: 100_000,
					amount: 100_000,
				},
			],
		},
	],
	[
		"USD",
		{
			currency: "USD",
			subtotal: 1150,
			discount: 115,
			tax: 0,
			total: 1035,
			lineItems: [
				{
					description: "Pro Plan",
					quantity: 1,
					unitAmount: 1150,
					amount: 1150,
				},
			],
		},
	],
]);

export type FixtureControls = FixtureWalletLog & {
	updateAttempt: (patch: Partial<StablecoinAttemptView>) => void;
	attemptStage: () => string | null;
	reportedTransactions: string[];
	payKeys: string[];
};

declare global {
	interface Window {
		__checkoutFixture?: FixtureControls;
	}
}

type StoredState = {
	currency: string;
	attempt: CheckoutAttemptView | null;
};

const STORAGE_KEY = "senly-checkout-fixture";

function readStored(persist: boolean): StoredState | null {
	if (!persist) return null;
	const raw = sessionStorage.getItem(STORAGE_KEY);
	if (raw === null) return null;
	// SAFETY: only `store` below writes this key, with a `StoredState`.
	return JSON.parse(raw) as StoredState;
}

function delayReservation(signal: AbortSignal) {
	signal.throwIfAborted();
	return new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", cancel);
			resolve();
		}, 1500);
		function cancel() {
			clearTimeout(timer);
			reject(signal.reason);
		}
		signal.addEventListener("abort", cancel, { once: true });
	});
}

function createDemoTransport(
	params: URLSearchParams,
	walletLog: FixtureWalletLog,
	persist: boolean,
	invoice?: FixtureInvoice,
): CheckoutTransport {
	const scenario = params.get("scenario");
	const renewal = !invoice && scenario === "renewal";
	const rememberAttempt =
		persist &&
		!params.has("preview") &&
		(invoice !== undefined || scenario !== "card-only");
	const startUsd = scenario === "usd" || scenario === "delayed";
	const startDelayed = scenario === "delayed";
	const stablecoin: StablecoinOption =
		params.get("paymentUri") === "verified"
			? {
					...STABLECOIN_OPTION,
					networks: STABLECOIN_OPTION.networks.map((network) => ({
						...network,
						paymentUriVerified: true,
					})),
				}
			: STABLECOIN_OPTION;
	const options = invoice
		? [invoice.currency === "KES" ? MOBILE_OPTION : stablecoin]
		: demoOptions(params, stablecoin);

	const stored = readStored(rememberAttempt);
	let currentCurrency =
		invoice?.currency ??
		stored?.currency ??
		(startUsd ? "USD" : options[0].currency);
	let currentAttempt: CheckoutAttemptView | null = stored?.attempt ?? null;
	let pollCount = 0;
	const reportedTransactions: string[] = [];
	const payKeys: string[] = [];
	const attemptsByKey = new Map<string, CheckoutAttemptView>();

	const store = () => {
		if (!rememberAttempt) return;
		const state: StoredState = {
			currency: currentCurrency,
			attempt: currentAttempt,
		};
		sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
	};

	const landedOnChain = new Set<string>();

	const settleOnChain = async (
		attempt: StablecoinAttemptView,
	): Promise<StablecoinAttemptView> => {
		if (attempt.stage === "confirming" && attempt.txId !== null)
			return landedOnChain.has(attempt.txId)
				? { ...attempt, stage: "succeeded", remaining: "0" }
				: attempt;
		if (attempt.stage !== "awaiting_transfer") return attempt;
		const network = stablecoin.networks.find(
			({ id }) => id === attempt.network,
		);
		const assetId = network?.assets.find(
			({ symbol }) => symbol === attempt.asset,
		)?.assetId;
		if (assetId === undefined) return attempt;
		for (const txId of reportedTransactions) {
			const landed = await transferLanded({
				txId,
				assetId,
				to: attempt.address,
				amount: attempt.remaining,
			}).catch(() => false);
			if (!landed) continue;
			landedOnChain.add(txId);
			return { ...attempt, stage: "confirming", txId };
		}
		return attempt;
	};

	window.__checkoutFixture = {
		...walletLog,
		updateAttempt(patch) {
			if (currentAttempt?.type !== "stablecoin") return;
			currentAttempt = {
				...currentAttempt,
				...patch,
				serverTime:
					patch.serverTime ?? new Date(Date.now() + 1_000).toISOString(),
			};
			store();
		},
		attemptStage: () => currentAttempt?.stage ?? null,
		reportedTransactions,
		payKeys,
	};

	return {
		async paymentOptions() {
			const totals = invoice
				? {
						currency: invoice.currency,
						subtotal: invoice.amount,
						discount: 0,
						tax: 0,
						total: invoice.amount,
						lineItems: [
							{
								description: "Pro Plan",
								quantity: 1,
								unitAmount: invoice.amount,
								amount: invoice.amount,
							},
						],
					}
				: DEMO_TOTALS.get(currentCurrency);
			return {
				currency: currentCurrency,
				options,
				totals:
					(renewal || invoice?.phone) && totals
						? {
								...totals,
								invoicePrefill: {
									contact: invoice
										? "W••• K••• · w•••@•••"
										: "A••• W••• · a•••@•••",
									savedMethod: {
										id: "invoice_phone_demo",
										label: "M-PESA",
										detail: invoice?.phone ?? "07••••5678",
									},
								},
							}
						: totals,
			};
		},
		async switchCurrency(currency) {
			currentCurrency = currency;
			currentAttempt = null;
			pollCount = 0;
			store();
			return DEMO_TOTALS.get(currency);
		},
		async pay(input, signal) {
			if (
				renewal &&
				(!("id" in input.selection) ||
					input.selection.id !== "invoice_phone_demo")
			)
				throw new Error("Expected the saved renewal phone");
			payKeys.push(input.idempotencyKey);
			if ("type" in input.selection && input.selection.type === "hosted") {
				currentAttempt = {
					type: "hosted",
					id:
						input.selection.id === "demo-mobile_money"
							? "mobile-attempt"
							: "demo-attempt",
					reference: null,
					stage: "pending",
				};
				return {
					nextAction: {
						type: "popup",
						provider: "demo",
						accessCode: "demo-session",
					},
				};
			}
			if (
				params.get("reservation") === "slow" &&
				"type" in input.selection &&
				input.selection.type === "stablecoin"
			)
				await delayReservation(signal);
			const cached = attemptsByKey.get(input.idempotencyKey);
			if (cached?.type === "stablecoin") {
				currentAttempt = cached;
				return { nextAction: { type: "send_transfer", attempt: cached } };
			}
			pollCount = 0;
			if ("type" in input.selection && input.selection.type === "stablecoin") {
				const selected = input.selection;
				const family =
					stablecoin.networks.find(({ id }) => id === selected.network)
						?.family ?? "evm";
				const amount = invoice ? String(invoice.amount * 10_000) : "10354213";
				const attempt: StablecoinAttemptView = {
					type: "stablecoin",
					id: `att_demo_sc_${attemptsByKey.size + 1}`,
					stage: "awaiting_transfer",
					network: selected.network,
					asset: selected.asset,
					amount,
					remaining: amount,
					decimals: 6,
					address: receiveAddress(family),
					paymentUri:
						selected.network === "base"
							? `ethereum:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913@8453/transfer?address=${BASE_ADDRESS}&uint256=${amount}`
							: null,
					expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
					serverTime: new Date().toISOString(),
					txId: null,
					networkDelayed: startDelayed,
				};
				attemptsByKey.set(input.idempotencyKey, attempt);
				currentAttempt = attempt;
				store();
				return { nextAction: { type: "send_transfer", attempt } };
			}
			const mobileAttempt: CheckoutAttemptView = {
				type: "mobile_money",
				id: `att_demo_mm_${attemptsByKey.size + 1}`,
				stage: "awaiting_approval",
				network:
					"network" in input.selection ? input.selection.network : "mpesa",
				reference: null,
				expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
				serverTime: new Date().toISOString(),
			};
			attemptsByKey.set(input.idempotencyKey, mobileAttempt);
			currentAttempt = mobileAttempt;
			return { nextAction: { type: "approve_on_phone" } };
		},
		async attempt() {
			if (!currentAttempt) return null;
			pollCount += 1;
			if (
				currentAttempt.type === "mobile_money" &&
				pollCount >= 2 &&
				scenario === "prompt-unanswered"
			) {
				currentAttempt = {
					...currentAttempt,
					stage: "failed",
					expiresAt: null,
				};
			} else if (
				currentAttempt.type === "mobile_money" &&
				scenario !== "prompt-pending" &&
				pollCount >= 2
			) {
				currentAttempt = {
					...currentAttempt,
					stage: "succeeded",
					reference: "QAB1234567",
					expiresAt: null,
				};
			}
			if (currentAttempt.type === "mobile_money") {
				currentAttempt = {
					...currentAttempt,
					serverTime: new Date().toISOString(),
				};
			}
			if (currentAttempt.type === "stablecoin") {
				currentAttempt = await settleOnChain(currentAttempt);
				store();
			}
			return currentAttempt;
		},
		async reportTransaction(input) {
			reportedTransactions.push(input.txId);
		},
	};
}

export function createFixtureClient(
	search: string,
	walletLog: FixtureWalletLog,
	persist: boolean,
	invoice?: FixtureInvoice,
): CheckoutClient {
	const params = new URLSearchParams(search);
	const apiURL = params.get("apiURL");
	const token = params.get("token");
	if (!invoice && apiURL && token) {
		return createCheckoutClient({ apiURL, token });
	}
	const transport = createDemoTransport(params, walletLog, persist, invoice);
	const returning = params.get("scenario") === "hosted-return";
	let opened = false;
	return createCheckoutClient({
		popups: [
			{
				id: "demo",
				async open(action) {
					if (params.get("scenario") === "card-only")
						await new Promise((resolve) => setTimeout(resolve, 1800));
					opened = action.accessCode === "demo-session";
				},
			},
		],
		transport: {
			...transport,
			async paymentOptions(signal) {
				const result = await transport.paymentOptions(signal);
				return returning ? { ...result, pending: { label: "Card" } } : result;
			},
			async attempt(signal) {
				if (returning)
					return {
						type: "hosted",
						id: "demo-return",
						stage: "succeeded",
						reference: "RETURN-0042",
					};
				const attempt = await transport.attempt(signal);
				return opened && attempt?.type === "hosted"
					? {
							...attempt,
							stage: "succeeded",
							reference:
								attempt.id === "mobile-attempt" ? "MOBILE-0042" : "CARD-0042",
						}
					: attempt;
			},
		},
	});
}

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

const BASE_ADDRESS = "0x8ba1f109551bD432803012645Ac136ddd64DBA72";

const STABLECOIN_OPTION: CheckoutPaymentOption = {
	type: "stablecoin",
	currency: "USD",
	networks: [
		{
			id: "base",
			family: "evm",
			chainId: "8453",
			name: "Base",
			feeAsset: "ETH",
			explorerName: "Basescan",
			explorerTxUrl: "https://basescan.org/tx/{tx}",
			expectedWaitSeconds: 20,
			paymentUriVerified: false,
			assets: [
				{
					symbol: "USDC",
					assetId:
						"eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
					decimals: 6,
				},
			],
			walletConnectProjectId: FIXTURE_WALLETCONNECT_PROJECT_ID,
		},
		{
			id: "polygon",
			family: "evm",
			chainId: "137",
			name: "Polygon",
			feeAsset: "POL",
			explorerName: "Polygonscan",
			explorerTxUrl: "https://polygonscan.com/tx/{tx}",
			expectedWaitSeconds: 30,
			paymentUriVerified: false,
			assets: [
				{
					symbol: "USDC",
					assetId:
						"eip155:137/erc20:0x3c499c542cef5e3811e1192ce70d8cc03d5c3359",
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
	networks: [{ id: "mpesa", name: "M-PESA", payWithReference: true }],
};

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

function createDemoTransport(
	params: URLSearchParams,
	walletLog: FixtureWalletLog,
	persist: boolean,
): CheckoutTransport {
	const scenario = params.get("scenario");
	const kesOnly = scenario === "kes-only";
	const startUsd = scenario === "usd" || scenario === "delayed";
	const startDelayed = scenario === "delayed";
	const stablecoin: CheckoutPaymentOption =
		STABLECOIN_OPTION.type === "stablecoin" &&
		params.get("paymentUri") === "verified"
			? {
					...STABLECOIN_OPTION,
					networks: STABLECOIN_OPTION.networks.map((network) => ({
						...network,
						paymentUriVerified: true,
					})),
				}
			: STABLECOIN_OPTION;
	const options: readonly CheckoutPaymentOption[] = kesOnly
		? [MOBILE_OPTION]
		: [MOBILE_OPTION, stablecoin];

	const stored = readStored(persist);
	let currentCurrency = stored?.currency ?? (startUsd ? "USD" : "KES");
	let currentAttempt: CheckoutAttemptView | null = stored?.attempt ?? null;
	let pollCount = 0;
	const reportedTransactions: string[] = [];
	const payKeys: string[] = [];
	const attemptsByKey = new Map<string, CheckoutAttemptView>();

	const store = () => {
		if (!persist) return;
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
		const network =
			STABLECOIN_OPTION.type === "stablecoin"
				? STABLECOIN_OPTION.networks.find(({ id }) => id === attempt.network)
				: undefined;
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
			return {
				currency: currentCurrency,
				options,
				totals: DEMO_TOTALS.get(currentCurrency),
			};
		},
		async switchCurrency(currency) {
			currentCurrency = currency;
			currentAttempt = null;
			pollCount = 0;
			store();
			return DEMO_TOTALS.get(currency);
		},
		async pay(input) {
			payKeys.push(input.idempotencyKey);
			const cached = attemptsByKey.get(input.idempotencyKey);
			if (cached?.type === "stablecoin") {
				currentAttempt = cached;
				return { nextAction: { type: "send_transfer", attempt: cached } };
			}
			pollCount = 0;
			if ("type" in input.selection && input.selection.type === "stablecoin") {
				const attempt: StablecoinAttemptView = {
					type: "stablecoin",
					id: `att_demo_sc_${attemptsByKey.size + 1}`,
					stage: "awaiting_transfer",
					network: input.selection.network,
					asset: input.selection.asset,
					amount: "10354213",
					remaining: "10354213",
					decimals: 6,
					address: BASE_ADDRESS,
					paymentUri: `ethereum:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913@8453/transfer?address=${BASE_ADDRESS}&uint256=10354213`,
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
			if (
				"type" in input.selection &&
				input.selection.type === "mobile_money" &&
				input.selection.channel === "paybill"
			) {
				const total = DEMO_TOTALS.get(currentCurrency);
				const attempt: CheckoutAttemptView = {
					type: "mobile_money",
					id: `att_demo_pb_${attemptsByKey.size + 1}`,
					stage: "awaiting_approval",
					network: input.selection.network,
					reference: null,
					payWithReference: {
						account: "600000",
						reference: "K7QM4XPA",
						amount: total?.total ?? 0,
						currency: currentCurrency,
						expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
						serverTime: new Date().toISOString(),
					},
					expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
					serverTime: new Date().toISOString(),
				};
				attemptsByKey.set(input.idempotencyKey, attempt);
				currentAttempt = attempt;
				return { nextAction: { type: "pay_with_reference", attempt } };
			}
			const mobileAttempt: CheckoutAttemptView = {
				type: "mobile_money",
				id: `att_demo_mm_${attemptsByKey.size + 1}`,
				stage: "awaiting_approval",
				network: "id" in input.selection ? "mpesa" : input.selection.network,
				reference: null,
				payWithReference: null,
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
			const paybill =
				currentAttempt.type === "mobile_money" &&
				currentAttempt.payWithReference !== null;
			if (
				currentAttempt.type === "mobile_money" &&
				!paybill &&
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
				(paybill
					? scenario === "paybill-paid" && pollCount >= 3
					: scenario !== "prompt-pending" && pollCount >= 2)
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
): CheckoutClient {
	const params = new URLSearchParams(search);
	const apiURL = params.get("apiURL");
	const token = params.get("token");
	if (apiURL && token) {
		return createCheckoutClient({ apiURL, token });
	}
	return createCheckoutClient({
		transport: createDemoTransport(params, walletLog, persist),
	});
}

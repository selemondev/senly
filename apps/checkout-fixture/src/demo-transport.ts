import {
	type CheckoutAttemptView,
	type CheckoutClient,
	type CheckoutPaymentOption,
	type CheckoutSessionTotals,
	type CheckoutTransport,
	createCheckoutClient,
	type StablecoinAttemptView,
} from "@senly/billing-core";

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
					assetId: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
					decimals: 6,
				},
			],
			walletConnectProjectId: null,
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
					assetId: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359",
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
			subtotal: 775,
			discount: 0,
			tax: 0,
			total: 775,
			lineItems: [
				{
					description: "Pro Plan",
					quantity: 1,
					unitAmount: 775,
					amount: 775,
				},
			],
		},
	],
]);

export type FixtureControls = {
	updateAttempt: (patch: Partial<StablecoinAttemptView>) => void;
	reportedTransactions: string[];
	payKeys: string[];
};

declare global {
	interface Window {
		__checkoutFixture?: FixtureControls;
	}
}

function createDemoTransport(scenario: string | null): CheckoutTransport {
	const kesOnly = scenario === "kes-only";
	const startUsd = scenario === "usd" || scenario === "delayed";
	const startDelayed = scenario === "delayed";
	const options: readonly CheckoutPaymentOption[] = kesOnly
		? [MOBILE_OPTION]
		: [MOBILE_OPTION, STABLECOIN_OPTION];

	let currentCurrency = startUsd ? "USD" : "KES";
	let currentAttempt: CheckoutAttemptView | null = null;
	let pollCount = 0;
	const reportedTransactions: string[] = [];
	const payKeys: string[] = [];
	const attemptsByKey = new Map<string, CheckoutAttemptView>();

	window.__checkoutFixture = {
		updateAttempt(patch) {
			if (currentAttempt?.type !== "stablecoin") return;
			currentAttempt = {
				...currentAttempt,
				...patch,
				serverTime:
					patch.serverTime ?? new Date(Date.now() + 1_000).toISOString(),
			};
		},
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
					amount: "7754213",
					remaining: "7754213",
					decimals: 6,
					address: BASE_ADDRESS,
					paymentUri: `ethereum:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913@8453/transfer?address=${BASE_ADDRESS}&uint256=7754213`,
					expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
					serverTime: new Date().toISOString(),
					txId: null,
					networkDelayed: startDelayed,
				};
				attemptsByKey.set(input.idempotencyKey, attempt);
				currentAttempt = attempt;
				return { nextAction: { type: "send_transfer", attempt } };
			}
			const mobileAttempt: CheckoutAttemptView = {
				type: "mobile_money",
				id: `att_demo_mm_${attemptsByKey.size + 1}`,
				stage: "awaiting_approval",
				network: "id" in input.selection ? "mpesa" : input.selection.network,
				reference: null,
			};
			attemptsByKey.set(input.idempotencyKey, mobileAttempt);
			currentAttempt = mobileAttempt;
			return { nextAction: { type: "approve_on_phone" } };
		},
		async attempt() {
			if (!currentAttempt) return null;
			pollCount += 1;
			if (currentAttempt.type === "mobile_money" && pollCount >= 2) {
				currentAttempt = {
					...currentAttempt,
					stage: "succeeded",
					reference: "QAB1234567",
				};
			}
			return currentAttempt;
		},
		async reportTransaction(input) {
			reportedTransactions.push(input.txId);
		},
	};
}

export function createFixtureClient(search: string): CheckoutClient {
	const params = new URLSearchParams(search);
	const apiURL = params.get("apiURL");
	const token = params.get("token");
	if (apiURL && token) {
		return createCheckoutClient({ apiURL, token });
	}
	return createCheckoutClient({
		transport: createDemoTransport(params.get("scenario")),
	});
}

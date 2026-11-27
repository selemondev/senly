import {
	type CheckoutAttemptView,
	type CheckoutClient,
	type CheckoutPaymentOption,
	type CheckoutSessionTotals,
	type CheckoutTransport,
	createCheckoutClient,
} from "@senly/billing-core";

const DEMO_OPTIONS: readonly CheckoutPaymentOption[] = [
	{
		type: "mobile_money",
		currency: "KES",
		networks: [{ id: "mpesa", name: "M-PESA" }],
	},
	{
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
				paymentUriVerified: true,
				assets: [
					{
						symbol: "USDC",
						assetId: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
						decimals: 6,
					},
				],
				walletConnectProjectId: null,
			},
		],
	},
];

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
			subtotal: 1_200,
			discount: 0,
			tax: 0,
			total: 1_200,
			lineItems: [
				{
					description: "Pro Plan",
					quantity: 1,
					unitAmount: 1_200,
					amount: 1_200,
				},
			],
		},
	],
]);

function createDemoTransport(): CheckoutTransport {
	let currentCurrency = "KES";
	let currentAttempt: CheckoutAttemptView | null = null;
	let pollCount = 0;

	return {
		async paymentOptions() {
			return {
				currency: currentCurrency,
				options: DEMO_OPTIONS,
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
			pollCount = 0;
			if ("type" in input.selection && input.selection.type === "stablecoin") {
				const attempt: CheckoutAttemptView = {
					type: "stablecoin",
					id: "att_demo_sc_1",
					stage: "awaiting_transfer",
					network: input.selection.network,
					asset: input.selection.asset,
					amount: "12000000",
					remaining: "12000000",
					decimals: 6,
					address: "0x8ba1f109551bD432803012645Ac136ddd64DBA72",
					paymentUri: null,
					expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
					serverTime: new Date().toISOString(),
					txId: null,
					networkDelayed: false,
				};
				currentAttempt = attempt;
				return { nextAction: { type: "send_transfer", attempt } };
			}
			currentAttempt = {
				type: "mobile_money",
				id: "att_demo_mm_1",
				stage: "awaiting_approval",
				network: "id" in input.selection ? "mpesa" : input.selection.network,
				reference: null,
			};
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
			if (currentAttempt?.type === "stablecoin") {
				currentAttempt = {
					...currentAttempt,
					stage: "detected",
					txId: input.txId,
				};
			}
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
	return createCheckoutClient({ transport: createDemoTransport() });
}

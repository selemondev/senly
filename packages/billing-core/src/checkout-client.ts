export type CheckoutOptionType = "mobile_money" | "stablecoin";

export type StablecoinAssetOption = {
	symbol: string;
	assetId: string;
	decimals: number;
};

export type StablecoinNetworkOption = {
	id: string;
	family: string;
	chainId: string;
	name: string;
	feeAsset: string;
	explorerName: string;
	explorerTxUrl: string;
	expectedWaitSeconds: number;
	paymentUriVerified: boolean;
	assets: readonly StablecoinAssetOption[];
	walletConnectProjectId: string | null;
};

export type MobileMoneyNetworkOption = {
	id: string;
	name: string;
};

export type CheckoutPaymentOption =
	| {
			type: "mobile_money";
			currency: string;
			networks: readonly MobileMoneyNetworkOption[];
	  }
	| {
			type: "stablecoin";
			currency: string;
			networks: readonly StablecoinNetworkOption[];
	  };

export type CheckoutPaymentChannel = "prompt" | "wallet" | "manual";

export type CheckoutPaymentSelection =
	| { type: "mobile_money"; network: string; channel: "prompt"; phone: string }
	| {
			type: "stablecoin";
			network: string;
			asset: string;
			channel: "wallet" | "manual";
	  };

export type StablecoinAttemptStage =
	| "awaiting_transfer"
	| "partially_paid"
	| "detected"
	| "confirming"
	| "succeeded"
	| "failed"
	| "expired"
	| "under_review";

export type StablecoinAttemptView = {
	type: "stablecoin";
	id: string;
	stage: StablecoinAttemptStage;
	network: string;
	asset: string;
	amount: string;
	remaining: string;
	decimals: number;
	address: string;
	paymentUri: string | null;
	expiresAt: string;
	serverTime: string;
	txId: string | null;
	networkDelayed: boolean;
};

export type MobileMoneyAttemptStage =
	| "awaiting_approval"
	| "succeeded"
	| "failed"
	| "expired";

export type MobileMoneyAttemptView = {
	type: "mobile_money";
	id: string;
	stage: MobileMoneyAttemptStage;
	network: string;
	reference: string | null;
};

export type CheckoutAttemptView =
	| StablecoinAttemptView
	| MobileMoneyAttemptView;

export type CheckoutNextAction =
	| { type: "approve_on_phone" }
	| { type: "send_transfer"; attempt: StablecoinAttemptView };

export type CheckoutPayResult = {
	nextAction: CheckoutNextAction;
};

export type CheckoutPayInput = {
	selection: CheckoutPaymentSelection;
	idempotencyKey: string;
	customer: { email: string; firstName: string; lastName: string };
};

export interface CheckoutTransport {
	paymentOptions(signal: AbortSignal): Promise<{
		currency: string;
		options: readonly CheckoutPaymentOption[];
	}>;
	switchCurrency(currency: string, signal: AbortSignal): Promise<void>;
	pay(input: CheckoutPayInput, signal: AbortSignal): Promise<CheckoutPayResult>;
	attempt(signal: AbortSignal): Promise<CheckoutAttemptView | null>;
	reportTransaction(
		input: { attemptId: string; txId: string },
		signal: AbortSignal,
	): Promise<void>;
}

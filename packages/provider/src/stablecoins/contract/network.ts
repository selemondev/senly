export type AttemptFlow = "PUSH_PROMPT" | "PAYER_TRANSFER" | "UNSOLICITED";

export interface ProviderAsset {
	id: string;
	symbol: string;
	decimals: number;
	unit: string;
	step: bigint;
	min: bigint;
	max: bigint | null;
	highValueFrom?: bigint;
	x402?: boolean;
}

export type ProviderPayer =
	| { type: "phone"; prefixes: readonly string[] }
	| { type: "address" };

export interface ProviderNetworkBase {
	id: string;
	slug: string;
	name: string;
	family: string;
	methodType: "mobile_money" | "stablecoin";
	testnet: boolean;
	payer: ProviderPayer;
	accounts: readonly string[];
	refundSources?: readonly string[];
	externalReversals?: boolean;
	acceptsUnsolicited: boolean;
	expectedWaitSeconds: { min: number; max: number };
	explorerName: string | null;
	explorerTxTemplate: string | null;
	chainId?: string | number | null;
	feeAsset?: string | null;
	paymentUriVerified?: boolean;
	browserTransports?: readonly "walletconnect"[];
}

export interface PayerTransferWindow {
	expiresAfterMs: number;
	minExpiresAfterMs: number;
	watchGraceMs: number;
	minWatchGraceMs: number;
	finalityBoundMs?: number;
}

export type ProviderNetwork =
	| (ProviderNetworkBase & {
			flow: "PUSH_PROMPT";
			assets: readonly ProviderAsset[];
			payWithReference?: PayerTransferWindow;
	  })
	| (ProviderNetworkBase & {
			flow: "PAYER_TRANSFER";
			window: PayerTransferWindow;
			assets: readonly (ProviderAsset & { reserveOffset?: boolean })[];
	  });

export interface ProviderTiming {
	checksAfterMs: readonly number[];
	checkEveryMs: number;
	hintChecksAfterMs: readonly number[];
	unknownOutcomeFailAfterMs: number | null;
	silentQueryAfterMs: number | null;
	promptExpiresAfterMs: number | null;
	promptWatchAfterMs: number | null;
	checkTimeoutMs?: number;
	receiptChecksAfterMs: Readonly<
		Partial<Record<AttemptFlow, readonly number[]>>
	>;
}

export type RefundsWithoutPort = "recorded" | "none";

export interface ProviderDescription {
	readonly customerPayoutCurrency?: string;
	networks: readonly ProviderNetwork[];
	refunds: "provider" | RefundsWithoutPort;
	partialRefunds: boolean;
	timing: ProviderTiming;
}

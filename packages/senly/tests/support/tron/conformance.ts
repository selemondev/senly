import {
	createTronAdapter,
	createTronFamily,
	type StablecoinRegistryAsset,
	type TronFamilySource,
	type TronRegistryNetwork,
} from "@senly/provider/stablecoins";

import type { PaymentProviderAdapter } from "@/core/payments/contract";

import type {
	AdapterConformanceHarness,
	ConformanceProvider,
} from "../conformance/adapter";
import type {
	FamilyConformanceHarness,
	FamilyConformanceProvider,
} from "../conformance/family";
import {
	NILE_RECORDED,
	type RecordedTronCall,
	SECRET_TRON_API_KEY,
	SECRET_TRON_PATH,
	type TronFault,
	tronReplay,
} from "./recorded-http";

export const NILE_USDT = "TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf";
export const NILE_ID = "tron:3448148188";
export const NILE_BASE = `https://tron.example/${SECRET_TRON_PATH}`;
export const NILE_AFTER = 73_105_750n;
export const NILE_FINAL_TX =
	"210da3b862249d02c228e35c381212516c7e688fc8482f5eba2969358d2b11f6";
export const NILE_FINAL_AMOUNT = 250_000_000n;
export const NILE_CHECKED_AT = new Date("2026-11-28T10:40:00.000Z");

export const nileAsset: StablecoinRegistryAsset = {
	id: `${NILE_ID}/trc20:${NILE_USDT}`,
	symbol: "USDT",
	address: NILE_USDT,
	canonicalAddress: NILE_USDT,
	decimals: 6,
	unit: "USD",
	step: 10_000n,
	min: 1_000_000n,
	max_amount: 10_000_000_000n,
	high_value_from: 1_000_000_000n,
	reserveOffset: true,
	source: NILE_RECORDED.host,
	checked: NILE_RECORDED.captured,
};

export const nileNetwork: TronRegistryNetwork = {
	id: NILE_ID,
	slug: "tron_nile",
	name: "Tron Nile",
	family: "tron",
	api_url: "https://nile.trongrid.io",
	testnet: true,
	fee_asset: "TRX",
	expected_wait_seconds: { min: 54, max: 90 },
	explorer_name: "Tronscan",
	explorer_tx_template: "https://nile.tronscan.org/#/transaction/{tx}",
	public_rpc_hosts: [],
	request_budget: { requestsPerSecond: 100, burst: 200 },
	payment_uri_verified: false,
	high_value_from: 1_000_000_000n,
	stall_after_seconds: 180,
	tx_id_pattern: /^[0-9a-f]{64}$/,
	faucets: [],
	window: {
		expiresAfterMs: 900_000,
		minExpiresAfterMs: 300_000,
		watchGraceMs: 3_600_000,
		minWatchGraceMs: 600_000,
		finalityBoundMs: 90_000,
	},
	assets: [nileAsset],
	source: NILE_RECORDED.host,
	checked: NILE_RECORDED.captured,
};

export const nileSources = (count: 1 | 2): readonly TronFamilySource[] =>
	count === 1
		? [{ url: NILE_BASE, apiKey: SECRET_TRON_API_KEY }]
		: [
				{ url: NILE_BASE, apiKey: SECRET_TRON_API_KEY },
				{ url: NILE_BASE, apiKey: null },
			];

export const createNileAdapter = (
	input: {
		readonly receivingAccount?: string;
		readonly sources?: 1 | 2;
		readonly extra?: readonly RecordedTronCall[];
		readonly backoffMs?: number;
	} = {},
) => {
	const replay = tronReplay(NILE_BASE, input.extra);
	const adapter: PaymentProviderAdapter = createTronAdapter({
		networks: [
			{
				network: nileNetwork,
				receivingAccount: input.receivingAccount ?? NILE_RECORDED.merchant,
				sources: nileSources(input.sources ?? 2),
				assets: [nileAsset],
			},
		],
		fetchFn: replay.fetchFn,
		now: () => NILE_CHECKED_AT,
		sourcePoolOptions: {
			baseBackoffMs: input.backoffMs ?? 1,
			maxBackoffMs: input.backoffMs ?? 5,
		},
	});
	return { adapter, replay };
};

export const createNileFamily = (
	input: {
		readonly receivingAccount?: string;
		readonly sources?: 1 | 2;
		readonly extra?: readonly RecordedTronCall[];
		readonly maxScanTransactions?: number;
	} = {},
) => {
	const replay = tronReplay(NILE_BASE, input.extra);
	const family = createTronFamily({
		networks: [
			{
				id: NILE_ID,
				chainReference: "3448148188",
				sources: nileSources(input.sources ?? 2),
				receivingAccount: input.receivingAccount ?? NILE_RECORDED.merchant,
				assets: [{ id: nileAsset.id, contract: NILE_USDT, decimals: 6 }],
				requestBudget: nileNetwork.request_budget,
			},
		],
		fetchFn: replay.fetchFn,
		maxScanTransactions: input.maxScanTransactions,
		now: () => NILE_CHECKED_AT,
	});
	return { family, replay };
};

const OPTION_VALUES = [SECRET_TRON_API_KEY, SECRET_TRON_PATH, NILE_BASE];

export const tronAdapterHarness = (): AdapterConformanceHarness & {
	createWithFaults(): {
		readonly adapter: PaymentProviderAdapter;
		readonly provider: ConformanceProvider;
		readonly setFault: (fault: TronFault) => void;
	};
} => {
	const createWithFaults = () => {
		const { adapter, replay } = createNileAdapter();
		const provider: ConformanceProvider = {
			fault: (next) => replay.setFault(next),
			requests: () => replay.requests(),
			effects: () => 0,
		};
		return { adapter, provider, setFault: replay.setFault };
	};
	const head = BigInt(NILE_RECORDED.head);
	return {
		name: "Tron (recorded Nile HTTP)",
		optionValues: OPTION_VALUES,
		samples: {
			payer: NILE_RECORDED.tokensOnlyAccount,
			receipt: `${NILE_FINAL_TX}:0`,
			recipient: NILE_RECORDED.merchant,
			providerReference: NILE_FINAL_TX,
			transaction: NILE_RECORDED.pendingTxId,
			untrustedSourceIp: "203.0.113.9",
			inbound: [],
			scan: {
				stream: NILE_ID,
				after: { order: NILE_AFTER, token: NILE_AFTER.toString() },
				upTo: { order: head, token: head.toString() },
				pending: [],
			},
		},
		create: () => {
			const { adapter, provider } = createWithFaults();
			return { adapter, provider };
		},
		createWithFaults,
	};
};

export const tronFamilyHarness = (): FamilyConformanceHarness => ({
	name: "Tron (recorded Nile HTTP)",
	optionValues: OPTION_VALUES,
	samples: {
		network: NILE_ID,
		asset: nileAsset.id,
		recipient: NILE_RECORDED.merchant,
		validAddress: NILE_RECORDED.tokensOnlyAccount,
		invalidAddresses: [
			"0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
			"4104263f295ce798c863f7012f314517483dfa469a",
			`${NILE_RECORDED.merchant}1`,
			NILE_RECORDED.merchant.toLowerCase(),
			"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
		],
		finalScan: {
			after: NILE_AFTER.toString(),
			upTo: NILE_RECORDED.head,
			expectedTxId: NILE_FINAL_TX,
			expectedAmount: NILE_FINAL_AMOUNT,
		},
		finalTxId: NILE_FINAL_TX,
		pendingTxId: NILE_RECORDED.pendingTxId,
		missingTxId: "ab".repeat(32),
	},
	create: () => {
		const { family, replay } = createNileFamily();
		const provider: FamilyConformanceProvider = {
			fault: (next) => replay.setFault(next),
			requests: () => replay.requests(),
		};
		return { family, provider };
	},
});

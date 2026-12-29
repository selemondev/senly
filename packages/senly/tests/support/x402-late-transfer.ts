import { createHash, randomUUID } from "node:crypto";

import { Currency } from "@senly/shared";

import { stripPrefix } from "@/core/db/utils";
import type { PaymentProviderAdapter } from "@/core/payments/contract";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { type NeutralJobDependencies } from "@/core/queue/workers/neutral-payment-jobs";
import { handleReceiptVerify } from "@/core/queue/workers/neutral-receipts";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestClockApp } from "@/test-support/test-clock-harness";

export const PROVIDER = "EVM";
export const NETWORK = "base-sepolia";
export const ASSET = "usdc";
export const RECEIVING = "0x1111111111111111111111111111111111111111";
export const PAYER = "0x2222222222222222222222222222222222222222";
export const PRICE_BASE_UNITS = 50_000n;
export const START = new Date("2030-01-01T00:00:00Z");

export const lateTransferAdapter = (transfer: {
	transaction: string;
	amount: bigint;
	matchKey: string;
}): PaymentProviderAdapter => ({
	id: PROVIDER,
	describe: () => ({
		networks: [
			{
				id: NETWORK,
				slug: NETWORK,
				name: "Base Sepolia",
				family: "evm",
				methodType: "stablecoin",
				testnet: true,
				payer: { type: "address" },
				accounts: [RECEIVING],
				acceptsUnsolicited: true,
				expectedWaitSeconds: { min: 2, max: 60 },
				explorerName: null,
				explorerTxTemplate: null,
				flow: "PAYER_TRANSFER",
				window: {
					expiresAfterMs: 120_000,
					minExpiresAfterMs: 60_000,
					watchGraceMs: 60_000,
					minWatchGraceMs: 60_000,
				},
				assets: [
					{
						id: ASSET,
						symbol: "USDC",
						decimals: 6,
						unit: Currency.USD,
						min: 10_000n,
						max: 10_000_000n,
						step: 10_000n,
					},
				],
			},
		],
		refunds: "recorded",
		partialRefunds: true,
		timing: {
			checksAfterMs: [2_000],
			checkEveryMs: 60_000,
			hintChecksAfterMs: [2_000],
			unknownOutcomeFailAfterMs: 300_000,
			silentQueryAfterMs: 1_800_000,
			promptExpiresAfterMs: 300_000,
			promptWatchAfterMs: 86_400_000,
			receiptChecksAfterMs: { UNSOLICITED: [0, 30_000] },
		},
	}),
	errors: {
		codes: {
			collect: new Map<string, string>(),
			refund: new Map<string, string>(),
			payout: new Map<string, string>(),
			balance: new Map<string, string>(),
		},
		fallback: "payment_initiation_failed",
	},
	check: async () => ({
		outcome: "passed",
		code: null,
		results: [],
		latestTime: null,
	}),
	collect: {
		normalizePayer: (_network, value) => value,
		prepare: ({ expectedAmount }) => ({
			type: "prepared",
			amount: expectedAmount,
			account: RECEIVING,
			matchKeys: [],
			nextAction: { type: "approve_on_phone" },
		}),
		send: async () => ({ type: "started", providerReference: "unused" }),
		query: async () => ({ status: "pending", raw: {} }),
		lookup: async () => ({
			status: "final",
			transfers: [
				{
					type: "transfer",
					transaction: transfer.transaction,
					origin: null,
					receipt: transfer.transaction,
					network: NETWORK,
					assetId: ASSET,
					from: PAYER,
					to: RECEIVING,
					amount: transfer.amount,
					matchKeys: [transfer.matchKey],
					occurredAt: START,
					trust: "final",
					facts: {},
				},
			],
		}),
	},
	inbound: { routes: {}, verify: async () => "trusted" },
	observe: {
		streams: () => [],
		head: async () => {
			throw new Error("the late-transfer adapter never scans");
		},
		scan: async () => {
			throw new Error("the late-transfer adapter never scans");
		},
	},
});

export const randomHash = () =>
	`0x${createHash("sha256").update(randomUUID()).digest("hex")}`;

export const jobDependencies = (
	app: TestClockApp,
	adapter: PaymentProviderAdapter,
): NeutralJobDependencies => {
	const registry = new ProviderRegistry();
	registry.register(adapter);
	return {
		context: { ...app.context, paymentRegistry: registry },
		adapter: app.context.adapter,
		internalAdapter: app.context.internalAdapter,
		queues: app.context.internalQueues,
		apiVersion: DEFAULT_VERSION,
	};
};

export const landTransfer = async (
	app: TestClockApp,
	matchKey: string,
	amount: bigint,
) => {
	const transaction = randomHash();
	const receipt = await app.context.internalAdapter.createPaymentReceipt({
		provider: PROVIDER,
		network: NETWORK,
		asset_id: ASSET,
		asset_amount: amount.toString(),
		provider_transaction_id: transaction,
		payment_reference: transaction,
		amount: Number(amount / 10_000n),
		currency: Currency.USD,
		provider_transaction_time: "20300101000500",
		occurred_at: Math.floor(START.getTime() / 1000) + 300,
		account: RECEIVING,
		payer_phone_number: "",
		payer_type: "address",
		payer_identifier: PAYER,
		payer_is_masked: false,
		raw: { transaction, match_keys: [matchKey] },
	});
	const result = await handleReceiptVerify(
		{ receipt_id: receipt.id, network: NETWORK },
		jobDependencies(
			app,
			lateTransferAdapter({ transaction, amount, matchKey }),
		),
	);
	return { receipt, result };
};

export const ledgerLegs = async (
	app: TestClockApp,
	sourceType: string,
	sourceId: string,
) =>
	(
		await app.database.pool.query<{
			account: string;
			direction: string;
			amount: string;
			currency: string;
		}>(
			`select account, direction, amount::text as amount, currency from ledger_entries
			  where source_type = $1 and source_id in ($2, $3)
			  order by account, direction`,
			[sourceType, sourceId, stripPrefix(sourceId)],
		)
	).rows.map((leg) => [
		leg.account,
		leg.direction,
		Number(leg.amount),
		leg.currency,
	]);

export const eventTypes = async (app: TestClockApp, objectId: string) =>
	(
		await app.database.pool.query<{ type: string }>(
			"select type from events where object_id in ($1, $2) order by sequence",
			[objectId, stripPrefix(objectId)],
		)
	).rows.map((event) => event.type);

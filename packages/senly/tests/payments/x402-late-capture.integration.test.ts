import { createHash, randomUUID } from "node:crypto";

import { Currency, PaymentIntentStatus } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { postPaymentCapture } from "@/core/payments/capture";
import type { PaymentProviderAdapter } from "@/core/payments/contract";
import { authorizationMatchKey } from "@/core/payments/match-keys";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { handleReceiptVerify } from "@/core/queue/workers/neutral-payment-jobs";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const PROVIDER = "EVM";
const NETWORK = "base-sepolia";
const ASSET = "usdc";
const RECEIVING = "0x1111111111111111111111111111111111111111";
const PAYER = "0x2222222222222222222222222222222222222222";
const PRICE_BASE_UNITS = 50_000n;
const START = new Date("2030-01-01T00:00:00Z");

const lateTransferAdapter = (transfer: {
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
			kind: "prepared",
			amount: expectedAmount,
			account: RECEIVING,
			matchKeys: [],
			nextAction: { type: "approve_on_phone" },
		}),
		send: async () => ({ kind: "started", providerReference: "unused" }),
		query: async () => ({ status: "pending", raw: {} }),
		lookup: async () => ({
			status: "final",
			transfers: [
				{
					kind: "transfer",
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

describe.skipIf(testClockUnavailable() !== null)(
	"a late x402 transfer after its attempt was voided",
	() => {
		let app: TestClockApp;
		let customerId: string;

		beforeAll(async () => {
			app = await createTestClockApp();
			const customer = await app.context.internalAdapter.createCustomer({
				email: `x402-late-${randomUUID()}@example.com`,
				first_name: "Agent",
			});
			customerId = customer.id;
		}, 300_000);

		afterAll(async () => {
			await app?.teardown();
		}, 60_000);

		const voidedPayment = async () => {
			const { internalAdapter } = app.context;
			const intent = await internalAdapter.createPaymentIntent({
				amount: 5,
				currency: Currency.USD,
				customer_id: customerId,
				provider: PROVIDER,
				metadata: { kind: "x402" },
			});
			const attempt = await internalAdapter.createPaymentAttempt({
				payment_intent_id: intent.id,
				provider: PROVIDER,
				network: NETWORK,
				account: RECEIVING,
				flow: "PAYER_TRANSFER",
				status: "PENDING",
				amount: 5,
				currency: Currency.USD,
				asset_id: ASSET,
				asset_symbol: "USDC",
				asset_decimals: 6,
				asset_unit: Currency.USD,
				asset_amount: PRICE_BASE_UNITS,
			});
			const nonce = `0x${createHash("sha256").update(randomUUID()).digest("hex")}`;
			const { payment } = await internalAdapter.saveX402Payment({
				verification: { isValid: true },
				provider: PROVIDER,
				payment_intent_id: intent.id,
				attempt_id: attempt.id,
				network: NETWORK,
				asset_id: ASSET,
				payer: PAYER,
				nonce,
				resource_url: "https://api.example.com/v1/market-data/quote",
				method: "GET",
				payment_identifier: null,
				request_fingerprint: "a".repeat(64),
				customer_id: customerId,
			});
			await internalAdapter.updatePaymentAttemptStatusIfCurrent(
				attempt.id,
				["PENDING"],
				{ status: "FAILED" },
			);
			await internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[intent.status],
				{ status: PaymentIntentStatus.CANCELED, canceled_at: START },
			);
			expect(
				(await internalAdapter.moveX402Payment(payment.id, { type: "VOID" }))
					?.status,
			).toBe("VOIDED");
			await internalAdapter.releasePaymentAttemptMatchKeys(attempt.id, {
				released_at: START,
				quarantine_until: START,
			});
			return {
				intent,
				attempt,
				payment,
				matchKey: authorizationMatchKey({
					assetId: ASSET,
					payer: PAYER,
					nonce,
				}),
			};
		};

		const lateTransfer = async (matchKey: string, amount: bigint) => {
			const transaction = `0x${createHash("sha256").update(randomUUID()).digest("hex")}`;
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
				provider_recorded_at: Math.floor(START.getTime() / 1000) + 300,
				receiver_account_id: RECEIVING,
				payer_phone_number: "",
				payer_type: "address",
				payer_identifier: PAYER,
				payer_is_masked: false,
				raw_payload: { transaction, match_keys: [matchKey] },
			});
			const registry = new ProviderRegistry();
			registry.register(lateTransferAdapter({ transaction, amount, matchKey }));
			const result = await handleReceiptVerify(
				{ receipt_id: receipt.id, network: NETWORK },
				{
					context: { ...app.context, paymentRegistry: registry },
					adapter: app.context.adapter,
					internalAdapter: app.context.internalAdapter,
					queues: app.context.internalQueues,
					apiVersion: DEFAULT_VERSION,
				},
			);
			return { receipt, result };
		};

		const legsFor = async (intentId: string) =>
			(
				await app.database.pool.query<{
					account: string;
					direction: string;
					amount: string;
					currency: string;
				}>(
					`select account, direction, amount::text as amount, currency from ledger_entries
					  where source_type = 'payment_intent' and source_id in ($1, $2)
					  order by account, direction`,
					[intentId, stripPrefix(intentId)],
				)
			).rows.map((leg) => [
				leg.account,
				leg.direction,
				Number(leg.amount),
				leg.currency,
			]);

		it("settles, moves the row VOIDED → UNDELIVERED and credits CREDITS_LIABILITY without revenue", async () => {
			const { intent, attempt, payment, matchKey } = await voidedPayment();
			expect(
				await app.context.internalAdapter.findHeldPaymentAttemptMatchKey(
					PROVIDER,
					NETWORK,
					matchKey,
				),
			).not.toBeNull();

			const { result } = await lateTransfer(matchKey, PRICE_BASE_UNITS);
			expect(result).toMatchObject({
				status: "final",
				matched: true,
				paymentIntentId: intent.id,
			});

			expect(
				(await app.context.internalAdapter.findX402PaymentById(payment.id))
					?.status,
			).toBe("UNDELIVERED");
			expect(
				(await app.context.internalAdapter.findPaymentIntentById(intent.id))
					?.status,
			).toBe("SUCCEEDED");
			expect(
				(await app.context.internalAdapter.findPaymentAttempt(attempt.id))
					?.status,
			).toBe("SUCCEEDED_LATE");
			expect(await legsFor(intent.id)).toEqual([
				["PROVIDER_CLEARING", "DEBIT", 5, "USD"],
				["CREDITS_LIABILITY", "CREDIT", 5, "USD"],
			]);
			expect(await app.ledgerViolations()).toEqual([]);
		}, 120_000);

		it("strips a caller's kind x402 and _senly_ metadata, and books revenue for an intent with no x402 row whatever its metadata says", async () => {
			const created = await app.request<{
				id: string;
				metadata: Record<string, string> | null;
			}>("POST", "/payment_intents", {
				customer_id: customerId,
				currency: Currency.USD,
				amount: 500,
				metadata: { kind: "x402", _senly_provider: "EVM", order: "A-7" },
			});
			expect(created.status, JSON.stringify(created.json)).toBe(201);
			expect(created.json.metadata).toEqual({ order: "A-7" });

			const spoofed = await app.context.internalAdapter.createPaymentIntent({
				amount: 500,
				currency: Currency.USD,
				customer_id: customerId,
				provider: PROVIDER,
				metadata: { kind: "x402" },
			});
			await postPaymentCapture(
				app.context.adapter,
				app.context.internalAdapter,
				app.context,
				{ ...spoofed, provider: PROVIDER },
			);
			expect(await legsFor(spoofed.id)).toEqual([
				["PROVIDER_CLEARING", "DEBIT", 500, "USD"],
				["REVENUE", "CREDIT", 500, "USD"],
			]);
		}, 120_000);

		it("does not bind a transfer whose amount differs from the attempt, even with a held ref:auth key", async () => {
			const { intent, payment, matchKey } = await voidedPayment();

			const { result } = await lateTransfer(matchKey, 40_000n);
			expect(result).toMatchObject({ matched: false });
			expect(
				(await app.context.internalAdapter.findX402PaymentById(payment.id))
					?.status,
			).toBe("VOIDED");
			expect(
				(await app.context.internalAdapter.findPaymentIntentById(intent.id))
					?.status,
			).toBe("CANCELED");
			expect(await legsFor(intent.id)).toEqual([]);
		}, 120_000);
	},
);

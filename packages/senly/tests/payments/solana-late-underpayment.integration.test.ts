import { solana } from "@senly/provider/solana";
import {
	createSolanaTwin,
	referenceMatchKey,
	SOLANA_PROVIDER_ID,
	type StablecoinTwinTransfer,
} from "@senly/provider/stablecoins";
import { Currency } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { runWithClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import {
	checkLedgerConservation,
	checkReceiptAllocationInvariants,
} from "@/core/ledger/ledger-reconciliation";
import { closeLiveAttempts } from "@/core/payments/attempts/attempt-rounds";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import {
	handleAttemptExpire,
	type NeutralJobDependencies,
} from "@/core/queue/workers/neutral-payment-jobs";
import { handleObserve } from "@/core/queue/workers/neutral-receipts";
import type { PaymentContext } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import { installCatalog } from "@/test-support/provider-scope";

const skip = integrationUnavailableReason();
const T0 = new Date("2026-11-26T10:00:00.000Z");
const PAYER = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const SOLANA_REF = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";

const silentLogger = partialFake<PaymentContext["logger"]>({
	info: () => {},
	warn: () => {},
	error: () => {},
	set: () => {},
	logWarning: () => {},
	flush: async () => {},
});

const fixedClock = (at: Date) => ({
	now: () => new Date(at.getTime()),
	testClockId: null,
});

describe.skipIf(skip !== null)(
	"Solana PAYER_TRANSFER match-key release and late-settlement amount enforcement (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let restoreCatalog: (() => void) | undefined;

		beforeAll(async () => {
			restoreCatalog = installCatalog({
				mode: "test",
				providers: {},
				transfers: [solana()],
			});
			kit = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			restoreCatalog?.();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			await kit.internalAdapter.ensureInvoiceNumberSequence();
		});

		const createFixture = async (amountCents = 1_000_000) => {
			const transfers: StablecoinTwinTransfer[] = [];
			const solTwin = createSolanaTwin({ initialHeight: 100n, transfers });
			const solNet = solTwin.describe().networks[0]!;
			const streamId = solTwin.observe!.streams()[0]!.id;
			const usdc = solNet.assets[0]!;
			const receivingAccount = solNet.accounts[0]!;
			const registry = new ProviderRegistry().register(solTwin);
			const context = partialFake<PaymentContext>({
				options: { version: DEFAULT_VERSION, rateLimit: { enabled: false } },
				version: DEFAULT_VERSION,
				appName: "solana-underpay-test",
				secret: "solana-underpay-secret-0123456789abcdef",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				paymentRegistry: registry,
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				logger: silentLogger,
			});
			const workerDeps = {
				context,
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				apiVersion: DEFAULT_VERSION,
				signal: new AbortController().signal,
			} satisfies NeutralJobDependencies;
			const observe = (at: Date) =>
				runWithClock(fixedClock(at), () =>
					handleObserve(
						{
							provider: SOLANA_PROVIDER_ID,
							stream: streamId,
							network: solNet.id,
						},
						workerDeps,
					),
				);
			await observe(T0);

			const customer = await kit.internalAdapter.createCustomer({
				email: `sol-${amountCents}@example.com`,
				first_name: "Buyer",
				phone_number: "+254700111222",
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: amountCents,
				currency: Currency.USD,
				customer_id: customer.id,
				provider: SOLANA_PROVIDER_ID,
			});
			const expectedBase = BigInt(amountCents) * 10_000n;
			const attempt = await kit.internalAdapter.createPaymentAttempt({
				payment_intent_id: intent.id,
				provider: SOLANA_PROVIDER_ID,
				network: solNet.id,
				flow: "PAYER_TRANSFER",
				status: "PENDING",
				amount: amountCents,
				currency: Currency.USD,
				asset_id: usdc.id,
				asset_symbol: usdc.symbol,
				asset_decimals: usdc.decimals,
				asset_unit: Currency.USD,
				asset_amount: expectedBase,
				asset_offset: 0n,
				asset_amount_received: 0n,
				account: receivingAccount,
				hint_reference: SOLANA_REF,
				expires_at: new Date(T0.getTime() + 60 * 60_000),
			});
			const group = await kit.internalAdapter.lockPaymentReservationGroup!({
				provider: SOLANA_PROVIDER_ID,
				network: solNet.id,
				account: receivingAccount,
				asset_id: usdc.id,
				step_amount: expectedBase,
			});
			await kit.internalAdapter.createPaymentAttemptMatchKey!({
				attempt_id: stripPrefix(attempt.id),
				provider: SOLANA_PROVIDER_ID,
				network: solNet.id,
				match_key: referenceMatchKey({
					recipient: receivingAccount,
					assetId: usdc.id,
					reference: SOLANA_REF,
				}),
				group_id: group.id,
				offset: 0n,
			});
			return {
				transfers,
				solNet,
				usdc,
				receivingAccount,
				registry,
				workerDeps,
				observe,
				intent,
				attempt,
				expectedBase,
			};
		};

		test("closeLiveAttempts keeps match key held for full-amount late recovery while rejecting a $0.01 dust transfer on a superseded $10,000 intent", async () => {
			const fx = await createFixture(1_000_000);

			await runWithClock(fixedClock(T0), () =>
				closeLiveAttempts(
					{
						adapter: kit.adapter,
						internalAdapter: kit.internalAdapter,
						paymentRegistry: fx.registry,
					},
					fx.intent.id,
					"SUPERSEDE",
				),
			);

			const { rows: keys } = await kit.pool.query<{
				active: boolean;
				reserved: boolean;
			}>("select active, reserved from payment_attempt_match_keys");
			expect(keys).toHaveLength(1);
			expect(keys[0]?.active).toBe(true);
			expect(keys[0]?.reserved).toBe(true);

			fx.transfers.push({
				network: fx.solNet.id,
				assetId: fx.usdc.id,
				txId: "5".repeat(88),
				eventIndex: 0,
				from: PAYER,
				to: fx.receivingAccount,
				amount: 10_000n,
				references: [SOLANA_REF],
				blockRef: 102n,
				blockTime: new Date(T0.getTime() + 10_000),
				status: "final",
			});
			await fx.observe(new Date(T0.getTime() + 10_000));

			const finalIntent = await kit.internalAdapter.findPaymentIntentById(
				fx.intent.id,
			);
			const finalAttempt = await kit.internalAdapter.findPaymentAttempt(
				fx.attempt.id,
			);
			const receipt =
				await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
					SOLANA_PROVIDER_ID,
					fx.solNet.id,
					`${"5".repeat(88)}:0`,
				);
			expect(finalIntent?.status).toBe("REQUIRES_CONFIRMATION");
			expect(finalAttempt?.status).toBe("SUPERSEDED");
			expect(receipt?.status).toBe("IGNORED");
			expect(receipt?.review_reason).toBe("low_value");
			expect(receipt?.settled_amount).toBeNull();
			expect(await checkReceiptAllocationInvariants(kit.adapter)).toEqual([]);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});

		test.each([
			{
				label: "$0.01 on SUPERSEDED",
				attemptStatus: "SUPERSEDED",
				sentBase: 10_000n,
				shouldSettle: false,
			},
			{
				label: "1 base unit short on SUPERSEDED",
				attemptStatus: "SUPERSEDED",
				sentBase: 9_999_999_999n,
				shouldSettle: false,
			},
			{
				label: "1 base unit short on FAILED",
				attemptStatus: "FAILED",
				sentBase: 9_999_999_999n,
				shouldSettle: false,
			},
			{
				label: "exact $10,000 on FAILED",
				attemptStatus: "FAILED",
				sentBase: 10_000_000_000n,
				shouldSettle: true,
			},
		])(
			"even with a still-active match key, $label settles=$shouldSettle",
			async ({ attemptStatus, sentBase, shouldSettle }) => {
				const fx = await createFixture(1_000_000);
				await kit.pool.query(
					"update payment_attempts set status = $1 where id = $2",
					[attemptStatus, stripPrefix(fx.attempt.id)],
				);

				fx.transfers.push({
					network: fx.solNet.id,
					assetId: fx.usdc.id,
					txId: "6".repeat(88),
					eventIndex: 0,
					from: PAYER,
					to: fx.receivingAccount,
					amount: sentBase,
					references: [SOLANA_REF],
					blockRef: 102n,
					blockTime: new Date(T0.getTime() + 10_000),
					status: "final",
				});
				await fx.observe(new Date(T0.getTime() + 10_000));

				const finalIntent = await kit.internalAdapter.findPaymentIntentById(
					fx.intent.id,
				);
				const finalAttempt = await kit.internalAdapter.findPaymentAttempt(
					fx.attempt.id,
				);
				const receipt =
					await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
						SOLANA_PROVIDER_ID,
						fx.solNet.id,
						`${"6".repeat(88)}:0`,
					);

				if (shouldSettle) {
					expect(finalIntent?.status).toBe("SUCCEEDED");
					expect(finalAttempt?.status).toBe("SUCCEEDED_LATE");
					expect(receipt?.status).toBe("SETTLED");
					expect(receipt?.settled_amount).toBe(1_000_000);
				} else {
					expect(finalIntent?.status).toBe("REQUIRES_CONFIRMATION");
					expect(finalAttempt?.status).toBe(attemptStatus);
					expect(receipt?.status).not.toBe("SETTLED");
					expect(receipt?.settled_amount).toBeNull();
				}
				expect(await checkReceiptAllocationInvariants(kit.adapter)).toEqual([]);
			},
		);

		test("direct intent-reference match of an underpaid $1.00 transfer refuses to settle a $10,000 PAYER_TRANSFER intent", async () => {
			const fx = await createFixture(1_000_000);
			await runWithClock(fixedClock(T0), () =>
				closeLiveAttempts(
					{
						adapter: kit.adapter,
						internalAdapter: kit.internalAdapter,
						paymentRegistry: fx.registry,
					},
					fx.intent.id,
					"SUPERSEDE",
				),
			);

			fx.transfers.push({
				network: fx.solNet.id,
				assetId: fx.usdc.id,
				txId: "7".repeat(88),
				eventIndex: 0,
				from: PAYER,
				to: fx.receivingAccount,
				amount: 1_000_000n,
				references: [fx.intent.id],
				blockRef: 102n,
				blockTime: new Date(T0.getTime() + 10_000),
				status: "final",
			});
			await fx.observe(new Date(T0.getTime() + 10_000));

			const finalIntent = await kit.internalAdapter.findPaymentIntentById(
				fx.intent.id,
			);
			const receipt =
				await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
					SOLANA_PROVIDER_ID,
					fx.solNet.id,
					`${"7".repeat(88)}:0`,
				);
			expect(finalIntent?.status).toBe("REQUIRES_CONFIRMATION");
			expect(receipt?.status).toBe("UNMATCHED");
			expect(receipt?.settled_amount).toBeNull();
			expect(await checkReceiptAllocationInvariants(kit.adapter)).toEqual([]);
		});

		test("concurrent closeLiveAttempts and $0.01 observe never settles the $10,000 intent", async () => {
			const fx = await createFixture(1_000_000);
			fx.transfers.push({
				network: fx.solNet.id,
				assetId: fx.usdc.id,
				txId: "8".repeat(88),
				eventIndex: 0,
				from: PAYER,
				to: fx.receivingAccount,
				amount: 10_000n,
				references: [SOLANA_REF],
				blockRef: 102n,
				blockTime: new Date(T0.getTime() + 10_000),
				status: "final",
			});

			await Promise.all([
				runWithClock(fixedClock(T0), () =>
					closeLiveAttempts(
						{
							adapter: kit.adapter,
							internalAdapter: kit.internalAdapter,
							paymentRegistry: fx.registry,
						},
						fx.intent.id,
						"SUPERSEDE",
					),
				),
				fx.observe(new Date(T0.getTime() + 10_000)),
			]);

			const finalIntent = await kit.internalAdapter.findPaymentIntentById(
				fx.intent.id,
			);
			const finalAttempt = await kit.internalAdapter.findPaymentAttempt(
				fx.attempt.id,
			);
			expect(finalIntent?.status).toBe("REQUIRES_CONFIRMATION");
			expect(finalAttempt?.status).toBe("SUPERSEDED");
			expect(await checkReceiptAllocationInvariants(kit.adapter)).toEqual([]);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});

		test("handleAttemptExpire releases match keys even when crediting held receipts throws", async () => {
			const fx = await createFixture(1_000_000);
			fx.transfers.push({
				network: fx.solNet.id,
				assetId: fx.usdc.id,
				txId: "9".repeat(88),
				eventIndex: 0,
				from: PAYER,
				to: fx.receivingAccount,
				amount: 500_000_000n,
				references: [SOLANA_REF],
				blockRef: 102n,
				blockTime: new Date(T0.getTime() + 60_000),
				status: "final",
			});
			await fx.observe(new Date(T0.getTime() + 60_000));
			const heldReceipt =
				await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
					SOLANA_PROVIDER_ID,
					fx.solNet.id,
					`${"9".repeat(88)}:0`,
				);
			expect(heldReceipt?.status).toBe("HELD");
			const failingAdapter = {
				...kit.internalAdapter,
				createPaymentIntent: async () => {
					throw new Error("simulated balance credit outage");
				},
			};
			const expiredAt = new Date(T0.getTime() + 2 * 60 * 60_000);
			await expect(
				runWithClock(fixedClock(expiredAt), () =>
					handleAttemptExpire(
						{ attempt_id: fx.attempt.id },
						{
							...fx.workerDeps,
							internalAdapter: failingAdapter,
							context: {
								...fx.workerDeps.context,
								internalAdapter: failingAdapter,
							},
						},
					),
				),
			).rejects.toThrow("simulated balance credit outage");

			const { rows: keys } = await kit.pool.query<{
				active: boolean;
				released_at: Date | null;
			}>("select active, released_at from payment_attempt_match_keys");
			expect(keys.length).toBeGreaterThanOrEqual(1);
			expect(keys.every((row) => !row.active && row.released_at !== null)).toBe(
				true,
			);
		});
	},
);

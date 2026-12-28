import { evm } from "@senly/provider/evm";
import { Currency, PaymentIntentStatus } from "@senly/shared";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runWithTransaction } from "@/core/context";
import { failAttemptAndIntent } from "@/core/payments/attempts/fail-attempt";
import { movePaymentAttempt } from "@/core/payments/attempts/status";
import { paymentErrorForOwner } from "@/core/payments/provider-errors";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { captureProviders } from "@/core/providers/configured";
import type { PaymentContext } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";
import { partialFake } from "@/test-support/partial-fake";
import { installCatalog } from "@/test-support/provider-scope";

const transfer = evm();
const PROVIDER = transfer.catalog().adapterId;
const NETWORK = "base";
const ACCOUNT = "0x1111111111111111111111111111111111111111";
const OUTAGE_MS = 10 * 60_000;
const ROUNDS = 6;

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"settle, expiry and network recovery racing on one attempt on %s",
	(engine) => {
		let db: MigratedDatabase;
		let restoreCatalog: (() => void) | undefined;

		beforeAll(async () => {
			restoreCatalog = installCatalog(
				captureProviders({ providers: { evm: transfer }, mode: "test" }),
			);
			db = await startMigratedDatabase(engine, schemaWithout([]));
		}, 300_000);

		afterAll(async () => {
			restoreCatalog?.();
			await db?.teardown();
		}, 60_000);

		const seedExpiredAttempt = async (at: Date) => {
			const customer = await db.internal.createCustomer({
				first_name: "Amina",
				email: `amina-${uuidv7()}@example.com`,
			});
			const intent = await db.internal.createPaymentIntent({
				customer_id: customer.id,
				amount: 2500,
				currency: Currency.USD,
			});
			await db.internal.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[intent.status],
				{ status: PaymentIntentStatus.PROCESSING },
			);
			const expiredAt = new Date(at.getTime() - 60_000);
			const attempt = await db.internal.createPaymentAttempt({
				payment_intent_id: intent.id,
				provider: PROVIDER,
				network: NETWORK,
				account: ACCOUNT,
				flow: "PAYER_TRANSFER",
				status: "PENDING",
				amount: 2500,
				currency: Currency.USD,
				asset_id: "base:usdc",
				asset_symbol: "USDC",
				asset_decimals: 6,
				asset_unit: Currency.USD,
				asset_amount: 25_000_000n,
				expires_at: expiredAt,
				watch_until: expiredAt,
			});
			return { intent, attempt, expiredAt };
		};

		it("finishes every round without a deadlock and never fails an attempt recovery extended", async () => {
			const context = partialFake<PaymentContext>({
				adapter: db.adapter,
				internalAdapter: db.internal,
				paymentRegistry: new ProviderRegistry(),
			});
			const deps: Parameters<typeof failAttemptAndIntent>[0] = {
				context,
				adapter: db.adapter,
				internalAdapter: db.internal,
				apiVersion: DEFAULT_VERSION,
			};

			for (let round = 0; round < ROUNDS; round += 1) {
				const recoveredAt = new Date(Date.now() + 60_000);
				await db.internal.recordProviderNetworkHealth({
					provider: PROVIDER,
					network: NETWORK,
					outcome: "failed",
					code: "PAYMENT_NETWORK_STALLED",
					checkedAt: new Date(recoveredAt.getTime() - OUTAGE_MS),
				});
				const { intent, attempt, expiredAt } =
					await seedExpiredAttempt(recoveredAt);

				const settle = () =>
					runWithTransaction(db.adapter, async () => {
						await db.internal.lockPaymentIntent(intent.id);
						const [live] = await db.internal.lockPaymentAttemptsForIntent(
							intent.id,
						);
						if (!live || live.status !== "PENDING") return;
						await movePaymentAttempt(
							{ adapter: db.adapter, internalAdapter: db.internal },
							live,
							{ type: "SETTLE" },
						);
					});
				const expire = () =>
					failAttemptAndIntent(
						deps,
						attempt,
						paymentErrorForOwner(
							context.paymentRegistry,
							{ provider: PROVIDER, network: NETWORK },
							"transaction_expired",
							recoveredAt,
						),
						`attempt-expire:${attempt.id}`,
						{ expiresBy: recoveredAt },
					);
				const recover = () =>
					runWithTransaction(db.adapter, async () => {
						const transition = await db.internal.recordProviderNetworkHealth({
							provider: PROVIDER,
							network: NETWORK,
							outcome: "passed",
							code: null,
							checkedAt: recoveredAt,
						});
						return transition.transition === "recovered"
							? db.internal.extendLivePayerTransferAttemptsForNetwork(
									PROVIDER,
									NETWORK,
									transition.outageDurationMs,
									recoveredAt,
								)
							: [];
					});

				const settled =
					round % 3 === 2
						? [
								await recover().then(
									(value) => ({ status: "fulfilled", value }) as const,
								),
								await expire().then(
									(value) => ({ status: "fulfilled", value }) as const,
								),
							]
						: await Promise.allSettled(
								round % 3 === 0
									? [settle(), expire(), recover()]
									: [recover(), expire(), settle()],
							);
				expect(
					settled.filter((result) => result.status === "rejected"),
				).toEqual([]);

				const final = await db.internal.findPaymentAttempt(attempt.id);
				const finalIntent = await db.internal.findPaymentIntentById(intent.id);
				const extended =
					final?.expires_at !== null &&
					final?.expires_at !== undefined &&
					final.expires_at.getTime() > expiredAt.getTime();
				expect(final?.status === "FAILED" && extended).toBe(false);
				if (final?.status === "FAILED") {
					expect(finalIntent?.status).toBe(
						PaymentIntentStatus.REQUIRES_CONFIRMATION,
					);
				} else {
					expect(finalIntent?.status).toBe(PaymentIntentStatus.PROCESSING);
				}
			}
		}, 300_000);
	},
);

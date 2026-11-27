import { Currency } from "@senly/shared";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

const NEW_TABLES = ["provider_network_health"];

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"provider_network_health on %s",
	(engine) => {
		let db: MigratedDatabase;
		let upgradedTables: Set<string>;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout(NEW_TABLES));
			const upgrade = await db.plan();
			upgradedTables = new Set(
				upgrade.statements.flatMap((entry) =>
					entry.kind !== "registry" ? [entry.table] : [],
				),
			);
			await db.apply(upgrade);
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("adds only provider_network_health and a second migrate run plans nothing", async () => {
			expect(upgradedTables).toEqual(new Set(NEW_TABLES));
			const second = await db.plan();
			expect(second.refusals).toEqual([]);
			expect(second.statements.map((entry) => entry.sql)).toEqual([]);
		});

		it("tracks healthy, unhealthy, inconclusive, and recovered transitions cleanly", async () => {
			const t0 = new Date("2026-11-27T10:00:00.000Z");
			const t1 = new Date("2026-11-27T10:05:00.000Z");
			const t2 = new Date("2026-11-27T10:06:00.000Z");
			const t3 = new Date("2026-11-27T10:10:00.000Z");
			const t4 = new Date("2026-11-27T10:15:00.000Z");
			const t5 = new Date("2026-11-27T10:20:00.000Z");

			const initialInconclusive = await db.internal.recordProviderNetworkHealth(
				{
					provider: "EVM",
					network: "base",
					outcome: "inconclusive",
					code: "PROVIDER_UNAVAILABLE",
					checkedAt: t0,
				},
			);
			expect(initialInconclusive.record).toBeNull();
			expect(
				await db.internal.findProviderNetworkHealth("EVM", "base"),
			).toBeNull();

			const becameHealthy = await db.internal.recordProviderNetworkHealth({
				provider: "EVM",
				network: "base",
				outcome: "passed",
				code: null,
				checkedAt: t1,
			});
			expect(becameHealthy.transition).toBe("became_healthy");
			expect(becameHealthy.record?.status).toBe("healthy");
			expect(becameHealthy.record?.healthy_since?.toISOString()).toBe(
				t1.toISOString(),
			);

			const inconclusiveWhileHealthy =
				await db.internal.recordProviderNetworkHealth({
					provider: "EVM",
					network: "base",
					outcome: "inconclusive",
					code: "PROVIDER_UNAVAILABLE",
					checkedAt: t2,
				});
			expect(inconclusiveWhileHealthy.transition).toBe("unchanged");
			expect(inconclusiveWhileHealthy.record?.status).toBe("healthy");

			const becameUnhealthy = await db.internal.recordProviderNetworkHealth({
				provider: "EVM",
				network: "base",
				outcome: "failed",
				code: "STABLECOIN_CHAIN_MISMATCH",
				checkedAt: t3,
			});
			expect(becameUnhealthy.transition).toBe("became_unhealthy");
			expect(becameUnhealthy.record?.status).toBe("unhealthy");
			expect(becameUnhealthy.record?.code).toBe("STABLECOIN_CHAIN_MISMATCH");
			expect(becameUnhealthy.record?.outage_started_at?.toISOString()).toBe(
				t3.toISOString(),
			);

			const inconclusiveWhileUnhealthy =
				await db.internal.recordProviderNetworkHealth({
					provider: "EVM",
					network: "base",
					outcome: "inconclusive",
					code: "PROVIDER_UNAVAILABLE",
					checkedAt: t4,
				});
			expect(inconclusiveWhileUnhealthy.transition).toBe("unchanged");
			expect(inconclusiveWhileUnhealthy.record?.status).toBe("unhealthy");
			expect(inconclusiveWhileUnhealthy.record?.code).toBe(
				"STABLECOIN_CHAIN_MISMATCH",
			);

			const recovered = await db.internal.recordProviderNetworkHealth({
				provider: "EVM",
				network: "base",
				outcome: "passed",
				code: null,
				checkedAt: t5,
			});
			expect(recovered.transition).toBe("recovered");
			expect(recovered.outageDurationMs).toBe(10 * 60_000);
			expect(recovered.record?.status).toBe("healthy");
			expect(recovered.record?.code).toBeNull();
			expect(recovered.record?.outage_started_at).toBeNull();
			expect(recovered.record?.healthy_since?.toISOString()).toBe(
				t5.toISOString(),
			);
		});

		it("extends live PAYER_TRANSFER attempt windows up to createdBefore and never shortens watch_until", async () => {
			const outageDurationMs = 10 * 60_000;

			const customer = await db.internal.createCustomer({
				first_name: "Amina",
				email: `amina-${uuidv7()}@example.com`,
			});
			const intentBefore = await db.internal.createPaymentIntent({
				customer_id: customer.id,
				amount: 2500,
				currency: Currency.USD,
			});
			const intentAfter = await db.internal.createPaymentIntent({
				customer_id: customer.id,
				amount: 2500,
				currency: Currency.USD,
			});
			const intentSettled = await db.internal.createPaymentIntent({
				customer_id: customer.id,
				amount: 2500,
				currency: Currency.USD,
			});

			const originalExpiresAt = new Date("2026-11-27T11:15:00.000Z");
			const originalWatchUntil = new Date("2026-11-27T11:25:00.000Z");
			const liveBeforeRecovery = await db.internal.createPaymentAttempt({
				payment_intent_id: intentBefore.id,
				provider: "EVM",
				network: "base",
				account: "0x1111111111111111111111111111111111111111",
				flow: "PAYER_TRANSFER",
				status: "PENDING",
				amount: 2500,
				currency: Currency.USD,
				asset_id: "base:usdc",
				asset_symbol: "USDC",
				asset_decimals: 6,
				asset_unit: Currency.USD,
				asset_amount: 25_000_000n,
				expires_at: originalExpiresAt,
				watch_until: originalWatchUntil,
				next_action: {
					type: "send_transfer",
					recipient: "0x1111111111111111111111111111111111111111",
					expires_at: Math.floor(originalExpiresAt.getTime() / 1000),
				},
			});

			const settledBeforeRecovery = await db.internal.createPaymentAttempt({
				payment_intent_id: intentSettled.id,
				provider: "EVM",
				network: "base",
				account: "0x1111111111111111111111111111111111111111",
				flow: "PAYER_TRANSFER",
				status: "SUCCEEDED",
				amount: 2500,
				currency: Currency.USD,
				asset_id: "base:usdc",
				asset_symbol: "USDC",
				asset_decimals: 6,
				asset_unit: Currency.USD,
				asset_amount: 25_000_000n,
				expires_at: originalExpiresAt,
				watch_until: originalWatchUntil,
			});

			const recoveredAt = new Date(
				Math.max(
					liveBeforeRecovery.created_at.getTime(),
					settledBeforeRecovery.created_at.getTime(),
				) + 5,
			);
			await new Promise((resolve) => setTimeout(resolve, 25));

			const liveAfterRecovery = await db.internal.createPaymentAttempt({
				payment_intent_id: intentAfter.id,
				provider: "EVM",
				network: "base",
				account: "0x1111111111111111111111111111111111111111",
				flow: "PAYER_TRANSFER",
				status: "PENDING",
				amount: 2500,
				currency: Currency.USD,
				asset_id: "base:usdc",
				asset_symbol: "USDC",
				asset_decimals: 6,
				asset_unit: Currency.USD,
				asset_amount: 25_000_000n,
				expires_at: originalExpiresAt,
				watch_until: originalWatchUntil,
				next_action: {
					type: "send_transfer",
					recipient: "0x1111111111111111111111111111111111111111",
					expires_at: Math.floor(originalExpiresAt.getTime() / 1000),
				},
			});
			expect(liveAfterRecovery.created_at.getTime()).toBeGreaterThan(
				recoveredAt.getTime(),
			);

			const extended =
				await db.internal.extendLivePayerTransferAttemptsForNetwork(
					"EVM",
					"base",
					outageDurationMs,
					recoveredAt,
				);
			expect(extended.map((row) => row.id)).toEqual([liveBeforeRecovery.id]);

			const expectedExpiresAt = new Date(
				originalExpiresAt.getTime() + outageDurationMs,
			);
			const expectedWatchUntil = new Date(
				originalWatchUntil.getTime() + outageDurationMs,
			);
			const reloadedBefore = await db.internal.findPaymentAttempt(
				liveBeforeRecovery.id,
			);
			expect(reloadedBefore?.expires_at?.toISOString()).toBe(
				expectedExpiresAt.toISOString(),
			);
			expect(reloadedBefore?.watch_until?.toISOString()).toBe(
				expectedWatchUntil.toISOString(),
			);
			expect(reloadedBefore?.next_action).toMatchObject({
				expires_at: Math.floor(expectedExpiresAt.getTime() / 1000),
			});

			const reloadedAfter = await db.internal.findPaymentAttempt(
				liveAfterRecovery.id,
			);
			expect(reloadedAfter?.expires_at?.toISOString()).toBe(
				originalExpiresAt.toISOString(),
			);
			expect(reloadedAfter?.watch_until?.toISOString()).toBe(
				originalWatchUntil.toISOString(),
			);

			const reloadedSettled = await db.internal.findPaymentAttempt(
				settledBeforeRecovery.id,
			);
			expect(reloadedSettled?.expires_at?.toISOString()).toBe(
				originalExpiresAt.toISOString(),
			);

			const shorterWatch = new Date(expectedWatchUntil.getTime() - 120_000);
			const notShortened = await db.internal.extendAttemptWatchUntil(
				liveBeforeRecovery.id,
				shorterWatch,
			);
			expect(notShortened?.watch_until?.toISOString()).toBe(
				expectedWatchUntil.toISOString(),
			);

			const longerWatch = new Date(expectedWatchUntil.getTime() + 600_000);
			const lengthened = await db.internal.extendAttemptWatchUntil(
				liveBeforeRecovery.id,
				longerWatch,
			);
			expect(lengthened?.watch_until?.toISOString()).toBe(
				longerWatch.toISOString(),
			);
		});
	},
);

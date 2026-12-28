import { darajaCatalogEntry } from "@senly/provider/catalog";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import {
	loadProviders,
	readStoredMode,
	stampModeOnFirstFullStart,
} from "@/core/providers/load";
import type { EnvSnapshot } from "@/core/providers/types";
import type { InternalAdapter } from "@/core/types/context";
import { databasePaymentRegistry } from "@/test-support/database-payment-registry";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	refusalOf,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

const NEW_TABLES = ["payment_instance_state"];

const TEST_ENV: EnvSnapshot = Object.freeze({
	NODE_ENV: "test",
	DARAJA_CONSUMER_KEY: "ck_acme_7f3a",
	DARAJA_CONSUMER_SECRET: "cs_acme_91bd",
	DARAJA_BUSINESS_SHORT_CODE: "600123",
	DARAJA_PASS_KEY: "pk_acme_c42e",
});

const LIVE_ENV: EnvSnapshot = Object.freeze({
	...TEST_ENV,
	NODE_ENV: "production",
	DARAJA_ENVIRONMENT: "production",
	SENLY_URL: "https://billing.acme.co.ke",
});

const startInput = (env: EnvSnapshot, storedMode: "live" | "test" | null) => ({
	env,
	catalog: [darajaCatalogEntry],
	baseURL: null,
	storedMode,
});

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"payment_instance_state on %s",
	(engine) => {
		let db: MigratedDatabase;
		let upgradedTables: Set<string>;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout(NEW_TABLES));
			const upgrade = await db.plan();
			upgradedTables = new Set(
				upgrade.statements
					.filter((entry) => entry.kind !== "registry")
					.map((entry) => entry.table),
			);
			await db.apply(upgrade);
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		const storedRows = () =>
			db.select("payment_instance_state", { singleton: true });

		const fullStart = async (env: EnvSnapshot) => {
			const input = startInput(env, await readStoredMode(db.internal));
			return stampModeOnFirstFullStart(
				db.internal,
				input,
				await loadProviders(input),
			);
		};

		const createIntent = async (testClockId: string | null) => {
			const customerId = uuidv7();
			const intentId = uuidv7();
			await db.insert("customers", {
				id: customerId,
				first_name: "Amina",
				email: `${customerId}@example.com`,
			});
			await db.insert("payment_intents", {
				currency: "KES",
				id: intentId,
				customer_id: customerId,
				amount: 150_000,
				test_clock_id: testClockId,
			});
			return intentId;
		};

		const saveAttempt = (internal: InternalAdapter, intentId: string) =>
			internal.createPaymentAttempt({
				payment_intent_id: `pi_${intentId}`,
				provider: "DARAJA",
				network: "mpesa",
				account: "600123",
				flow: "PUSH_PROMPT",
				amount: 150_000,
				currency: "KES",
				asset_id: "KES",
				asset_symbol: "KES",
				asset_decimals: 2,
				asset_unit: "KES",
				asset_amount: 150_000n,
			});

		const saveReceipt = (
			internal: InternalAdapter,
			intentId: string,
			transactionId: string,
		) =>
			internal.createPaymentReceipt({
				currency: "KES",
				provider: "DARAJA",
				provider_transaction_id: transactionId,
				payment_reference: "INV-2041",
				amount: 150_000,
				provider_transaction_time: "20261122093000",
				occurred_at: 1_795_339_800,
				account: "600123",
				payer_phone_number: "254708374149",
				payer_is_masked: false,
				payment_intent_id: `pi_${intentId}`,
				raw: {},
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "150000",
			});

		const createAttempt = async (testClockId: string | null) => {
			await saveAttempt(db.internal, await createIntent(testClockId));
		};

		const instanceIn = (mode: "live" | "test") =>
			createInternalAdapter(db.adapter, {
				paymentRegistry: databasePaymentRegistry(),
				runningPaymentMode: () => mode,
			});

		const savedRows = async (intentId: string) => ({
			attempts: (
				await db.select("payment_attempts", { payment_intent_id: intentId })
			).length,
			receipts: (
				await db.select("payment_receipts", { payment_intent_id: intentId })
			).length,
		});

		it("adds only payment_instance_state, and a second migrate run plans nothing", async () => {
			expect(upgradedTables).toEqual(new Set(NEW_TABLES));
			const second = await db.plan();
			expect(second.refusals).toEqual([]);
			expect(second.statements.map((entry) => entry.sql)).toEqual([]);
		});

		it("stores no mode at a start while every attempt is on a test clock, with the attempt on the 101st test-clock intent", async () => {
			const testClockId = uuidv7();
			await db.insert("test_clocks", {
				id: testClockId,
				name: "Renewal rehearsal",
				frozen_time: new Date("2026-11-21T09:00:00.000Z"),
				outcome_queue: "[]",
				simulated_results: "{}",
			});
			const customerId = uuidv7();
			await db.insert("customers", {
				id: customerId,
				first_name: "Amina",
				email: `${customerId}@example.com`,
			});
			for (let intent = 1; intent <= 100; intent++) {
				await db.insert("payment_intents", {
					currency: "KES",
					id: uuidv7(),
					customer_id: customerId,
					amount: 150_000,
					test_clock_id: testClockId,
				});
			}
			await createAttempt(testClockId);

			const report = await fullStart(TEST_ENV);

			expect(report.storedMode).toBeNull();
			expect(report.providers[0]?.networks[0]?.state).toBe("active");
			expect(await storedRows()).toEqual([]);
		});

		it("stores the environment mode once when five processes first start on a database that holds an attempt", async () => {
			await createAttempt(null);

			const reports = await Promise.all(
				[1, 2, 3, 4, 5].map(() => fullStart(TEST_ENV)),
			);

			expect(reports.map((report) => report.storedMode)).toEqual([
				"test",
				"test",
				"test",
				"test",
				"test",
			]);
			expect(
				reports.map((report) => report.providers[0]?.networks[0]?.state),
			).toEqual(["active", "active", "active", "active", "active"]);
			const rows = await storedRows();
			expect(rows.map((row) => row.mode)).toEqual(["test"]);
		});

		it("blocks every network with instance_mode_changed on a production start of a test-mode database and leaves the row unchanged", async () => {
			const [before] = await storedRows();
			const stored = await db.internal.findPaymentInstanceState();

			const report = await fullStart(LIVE_ENV);

			expect(report.mode).toBe("live");
			expect(report.storedMode).toBe("test");
			const configured = report.providers
				.flatMap((provider) => provider.networks)
				.filter((network) => network.state !== "unset");
			expect(configured.map((network) => network.id)).toEqual(["mpesa"]);
			for (const network of configured) {
				expect(network).toMatchObject({
					state: "mode_blocked",
					reasons: [{ kind: "instance_mode_changed", stored: "test" }],
				});
			}
			expect(await db.internal.stampPaymentInstanceMode("live")).toEqual({
				mode: "test",
				set_at: stored?.set_at,
			});
			expect(await storedRows()).toEqual([before]);
		});

		it("refuses an update of the stored mode", async () => {
			expect(
				await refusalOf(
					db.update(
						"payment_instance_state",
						{ mode: "live" },
						{ singleton: true },
					),
				),
			).toEqual({
				kind: "guard",
				text: expect.stringContaining("payment_instance_state"),
			});
			expect((await storedRows()).map((row) => row.mode)).toEqual(["test"]);
		});

		it("refuses a live instance's attempt and receipt saves on a test database and writes neither", async () => {
			const live = instanceIn("live");
			const intentId = await createIntent(null);

			const refusals = await Promise.allSettled([
				saveAttempt(live, intentId),
				saveReceipt(live, intentId, "SKL4A1B2C3"),
				saveAttempt(live, intentId),
				saveReceipt(live, intentId, "SKL4A1B2C4"),
			]);

			expect(
				refusals.map((result) =>
					result.status === "rejected" ? result.reason : result.value,
				),
			).toEqual(
				Array.from({ length: 4 }, () =>
					expect.objectContaining({
						errorCode: "INSTANCE_MODE_CHANGED",
						context: { stored_mode: "test", running_mode: "live" },
					}),
				),
			);
			expect(await savedRows(intentId)).toEqual({ attempts: 0, receipts: 0 });
			expect((await storedRows()).map((row) => row.mode)).toEqual(["test"]);
		});

		it("refuses a live instance's later saves after its first refusal", async () => {
			const live = instanceIn("live");
			const intentId = await createIntent(null);
			await expect(saveAttempt(live, intentId)).rejects.toMatchObject({
				errorCode: "INSTANCE_MODE_CHANGED",
			});

			await expect(
				saveReceipt(live, intentId, "SKL4A1B2C5"),
			).rejects.toMatchObject({ errorCode: "INSTANCE_MODE_CHANGED" });
			expect(await savedRows(intentId)).toEqual({ attempts: 0, receipts: 0 });
		});

		it("saves a test instance's attempt and receipt on a test database", async () => {
			const test = instanceIn("test");
			const intentId = await createIntent(null);
			const laterIntentId = await createIntent(null);

			await saveAttempt(test, intentId);
			await saveReceipt(test, intentId, "SKL4A1B2C6");
			await saveAttempt(test, laterIntentId);

			expect(await savedRows(intentId)).toEqual({ attempts: 1, receipts: 1 });
			expect(await savedRows(laterIntentId)).toEqual({
				attempts: 1,
				receipts: 0,
			});
			expect((await storedRows()).map((row) => row.mode)).toEqual(["test"]);
		});

		it("refuses a live instance's attempt status change and receipt claim on a test database and leaves both rows unchanged", async () => {
			const live = instanceIn("live");
			const intentId = await createIntent(null);
			const attempt = await saveAttempt(db.internal, intentId);
			const receipt = await db.internal.createPaymentReceipt({
				currency: "KES",
				provider: "DARAJA",
				provider_transaction_id: "SKL4A1B2C7",
				payment_reference: "INV-2042",
				amount: 150_000,
				provider_transaction_time: "20261122094500",
				occurred_at: 1_795_340_700,
				account: "600123",
				payer_phone_number: "254708374149",
				payer_is_masked: false,
				raw: {},
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "150000",
			});

			await expect(
				live.updatePaymentAttemptStatusIfCurrent(attempt.id, ["STARTED"], {
					status: "PENDING",
				}),
			).rejects.toMatchObject({ errorCode: "INSTANCE_MODE_CHANGED" });
			await expect(
				live.claimPaymentReceipt(receipt.id, `pi_${intentId}`),
			).rejects.toMatchObject({ errorCode: "INSTANCE_MODE_CHANGED" });

			expect(
				(
					await db.select("payment_attempts", { payment_intent_id: intentId })
				).map((row) => row.status),
			).toEqual(["STARTED"]);
			expect(
				(
					await db.select("payment_receipts", {
						provider_transaction_id: "SKL4A1B2C7",
					})
				).map((row) => row.payment_intent_id),
			).toEqual([null]);
		});
	},
);

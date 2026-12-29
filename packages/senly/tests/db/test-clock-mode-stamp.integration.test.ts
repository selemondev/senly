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
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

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

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"test-clock payments and the stored payment mode on %s",
	(engine) => {
		let db: MigratedDatabase;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout([]));
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		const storedModes = async () =>
			(await db.select("payment_instance_state", { singleton: true })).map(
				(row) => row.mode,
			);

		const fullStart = async (env: EnvSnapshot) => {
			const input = {
				env,
				catalog: [darajaCatalogEntry],
				baseURL: null,
				storedMode: await readStoredMode(db.internal),
			};
			return stampModeOnFirstFullStart(
				db.internal,
				input,
				await loadProviders(input),
			);
		};

		const instanceIn = (mode: "live" | "test") =>
			createInternalAdapter(db.adapter, {
				paymentRegistry: databasePaymentRegistry(),
				runningPaymentMode: () => mode,
			});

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

		const createClockIntent = async () => {
			const testClockId = uuidv7();
			await db.insert("test_clocks", {
				id: testClockId,
				name: "Renewal rehearsal",
				frozen_time: new Date("2026-11-21T09:00:00.000Z"),
				outcome_queue: "[]",
				simulated_results: "{}",
			});
			return createIntent(testClockId);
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

		const saveUnmatchedPaybillReceipt = (
			internal: InternalAdapter,
			transactionId: string,
			simulated: boolean,
		) =>
			internal.createPaymentReceipt({
				currency: "KES",
				provider: "DARAJA",
				provider_transaction_id: transactionId,
				payment_reference: "ACME-0042",
				amount: 50_000,
				provider_transaction_time: "20261122101500",
				occurred_at: 1_795_342_500,
				account: "600123",
				payer_phone_number: "254708374149",
				payer_is_masked: false,
				raw: {},
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "50000",
				simulated,
			});

		it("records no mode at start when the only receipt is an unmatched simulated paybill receipt", async () => {
			await saveUnmatchedPaybillReceipt(instanceIn("test"), "SKM1S1M001", true);

			const report = await fullStart(TEST_ENV);

			expect(report.storedMode).toBeNull();
			expect(await storedModes()).toEqual([]);
		});

		it("counts a real unmatched paybill receipt as a payment at start", async () => {
			await saveUnmatchedPaybillReceipt(db.internal, "SKM1R3A001", false);

			expect(await db.internal.holdsPaymentsOffTestClock()).toBe(true);
		});

		it("stores test when a test-clock attempt first settles, then refuses a live configuration", async () => {
			const twinIntentId = await createClockIntent();
			const attempt = await saveAttempt(db.internal, twinIntentId);
			expect(await storedModes()).toEqual([]);

			await db.internal.updatePaymentAttemptStatusIfCurrent(
				attempt.id,
				["STARTED"],
				{ status: "SUCCEEDED" },
			);
			expect(await storedModes()).toEqual(["test"]);

			const report = await fullStart(LIVE_ENV);
			expect(report.storedMode).toBe("test");
			const configured = report.providers
				.flatMap((provider) => provider.networks)
				.filter((network) => network.state !== "unset");
			expect(configured.map((network) => network.id)).toEqual(["mpesa"]);
			for (const network of configured) {
				expect(network).toMatchObject({
					state: "mode_blocked",
					reasons: [{ type: "instance_mode_changed", stored: "test" }],
				});
			}
			expect(await db.internal.stampPaymentInstanceMode("live")).toMatchObject({
				mode: "test",
			});
			await expect(
				saveAttempt(instanceIn("live"), await createIntent(null)),
			).rejects.toMatchObject({
				errorCode: "INSTANCE_MODE_CHANGED",
				context: { stored_mode: "test", running_mode: "live" },
			});
			expect(await storedModes()).toEqual(["test"]);
		});
	},
);

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import {
	loadProviders,
	readStoredMode,
	stampModeOnFirstFullStart,
} from "@/core/providers/load";
import type { EnvSnapshot } from "@/core/providers/types";
import type { InternalAdapter } from "@/core/types/context";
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

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"test-clock payments and the stored payment mode on %s",
	(engine) => {
		let db: MigratedDatabase;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout([]), {
				caseInvariants: false,
			});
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
			createInternalAdapter(db.adapter, { runningPaymentMode: () => mode });

		const saveUnmatchedPaybillReceipt = (
			internal: InternalAdapter,
			transactionId: string,
			simulated: boolean,
		) =>
			internal.createPaymentReceipt({
				provider: "DARAJA",
				provider_transaction_id: transactionId,
				payment_reference: "ACME-0042",
				amount: 50_000,
				provider_transaction_time: "20261122101500",
				provider_recorded_at: 1_795_342_500,
				receiver_account_id: "600123",
				payer_phone_number: "254708374149",
				payer_phone_number_is_masked: false,
				raw_payload: {},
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
	},
);

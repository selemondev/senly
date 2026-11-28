import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import { pendingSteps, runPendingSteps } from "../../src/migrations/run-steps";
import { attemptReceivingAccounts } from "../../src/migrations/steps/2026-11-28-03-attempt-receiving-accounts";

const PAYBILL = "600000";
const TILL = "5123456";

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"2026-11-28-03-attempt-receiving-accounts after_diff step on %s",
	(engine) => {
		let db: MigratedDatabase;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout([]));
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("fills empty M-PESA attempt and receipt accounts with the account pinned before they were written, leaves till-number, older and test-clock rows alone, and plans nothing on a second migrate", async () => {
			const before = new Date("2026-11-20T09:00:00.000Z");
			const pinned = new Date("2026-11-21T09:00:00.000Z");
			const after = new Date("2026-11-27T09:00:00.000Z");
			await db.insert("provider_network_accounts", {
				provider: "DARAJA",
				network: "mpesa",
				account: PAYBILL,
				accepted_at: pinned,
			});

			const customerId = randomUUID();
			await db.insert("customers", {
				id: customerId,
				email: `receiving-accounts-${customerId}@example.com`,
				first_name: "Payer",
				balance: 0,
				created_at: before,
				updated_at: before,
			});
			const clockId = randomUUID();
			await db.insert("test_clocks", {
				id: clockId,
				name: "receiving accounts",
				frozen_time: after,
				status: "READY",
				outcome_queue: JSON.stringify([]),
				simulated_results: JSON.stringify([]),
				created_at: before,
				updated_at: before,
			});
			const intent = async (testClockId: string | null) => {
				const id = randomUUID();
				await db.insert("payment_intents", {
					id,
					customer_id: customerId,
					amount: 4_200,
					currency: "KES",
					status: "PROCESSING",
					test_clock_id: testClockId,
					created_at: before,
					updated_at: before,
				});
				return id;
			};
			const liveIntent = await intent(null);
			const clockIntent = await intent(clockId);

			const attempt = async (
				intentId: string,
				account: string,
				createdAt: Date,
			) => {
				const id = randomUUID();
				await db.insert("payment_attempts", {
					id,
					payment_intent_id: intentId,
					provider: "DARAJA",
					network: "mpesa",
					account,
					flow: "PUSH_PROMPT",
					status: "SUPERSEDED",
					payer_type: "phone",
					payer_identifier: "254708374149",
					amount: 4_200,
					currency: "KES",
					asset_id: "KES",
					asset_symbol: "KES",
					asset_decimals: 2,
					asset_unit: "KES",
					asset_amount: "4200",
					asset_offset: "0",
					asset_amount_received: "0",
					created_at: createdAt,
					updated_at: createdAt,
				});
				return id;
			};

			const receipt = async (
				intentId: string | null,
				account: string,
				createdAt: Date,
			) => {
				const id = randomUUID();
				await db.insert("payment_receipts", {
					id,
					provider: "DARAJA",
					provider_transaction_id: `tx-${id}`,
					payment_reference: `tx-${id}`,
					amount: 4_200,
					currency: "KES",
					provider_transaction_time: "20261127090000",
					provider_recorded_at: createdAt,
					receiver_account_id: account,
					payer_phone_number: "",
					payer_is_masked: false,
					payment_intent_id: intentId,
					raw_payload: JSON.stringify({}),
					simulated: false,
					status: "SETTLED",
					status_changes: JSON.stringify([]),
					network: "mpesa",
					asset_id: "KES",
					asset_amount: "4200",
					account,
					occurred_at: createdAt,
					created_at: createdAt,
					updated_at: createdAt,
				});
				return id;
			};

			const attempts = {
				empty: await attempt(liveIntent, "", after),
				beforePin: await attempt(liveIntent, "", before),
				testClock: await attempt(clockIntent, "", after),
				tillNumber: await attempt(liveIntent, TILL, after),
			};
			const receipts = {
				empty: await receipt(liveIntent, "", after),
				unmatched: await receipt(null, "", after),
				beforePin: await receipt(liveIntent, "", before),
				testClock: await receipt(clockIntent, "", after),
				tillNumber: await receipt(liveIntent, TILL, after),
			};

			expect(
				await attemptReceivingAccounts.isApplied(db.query, db.dialect),
			).toBe(false);
			const runContext = {
				query: db.query,
				dialect: db.dialect,
				steps: [attemptReceivingAccounts],
				schemaTables: new Set(attemptReceivingAccounts.tables),
				rerun: "npx @senly/cli migrate",
			};
			expect(await runPendingSteps(runContext, "after_diff")).toEqual([
				attemptReceivingAccounts.id,
			]);
			expect(
				await attemptReceivingAccounts.isApplied(db.query, db.dialect),
			).toBe(true);

			const attemptAccount = async (id: string) =>
				(await db.select("payment_attempts", { id }))[0]?.account;
			const receiptAccounts = async (id: string) => {
				const row = (await db.select("payment_receipts", { id }))[0];
				return [row?.receiver_account_id, row?.account];
			};
			expect({
				empty: await attemptAccount(attempts.empty),
				beforePin: await attemptAccount(attempts.beforePin),
				testClock: await attemptAccount(attempts.testClock),
				tillNumber: await attemptAccount(attempts.tillNumber),
			}).toEqual({
				empty: PAYBILL,
				beforePin: "",
				testClock: "",
				tillNumber: TILL,
			});
			expect({
				empty: await receiptAccounts(receipts.empty),
				unmatched: await receiptAccounts(receipts.unmatched),
				beforePin: await receiptAccounts(receipts.beforePin),
				testClock: await receiptAccounts(receipts.testClock),
				tillNumber: await receiptAccounts(receipts.tillNumber),
			}).toEqual({
				empty: [PAYBILL, PAYBILL],
				unmatched: [PAYBILL, PAYBILL],
				beforePin: ["", ""],
				testClock: ["", ""],
				tillNumber: [TILL, TILL],
			});
			expect(await pendingSteps(runContext)).toEqual([]);
		});
	},
);

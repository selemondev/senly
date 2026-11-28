import { randomUUID } from "node:crypto";

import { buildSchema } from "@senly/schema/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SENLY_TABLES_VERSION } from "@/core/db/schema";
import { resolveSenlyTablesAtVersion } from "@/core/schema-registry";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	classifyRefusal,
	MIGRATED_ENGINES,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import { runPendingSteps } from "../../src/migrations/run-steps";
import { payerRetention } from "../../src/migrations/steps/2026-11-26-08-payer-retention";

const currentTables = resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables;
const previousTables = resolveSenlyTablesAtVersion("2026-08-27").tables;
const fullSchema = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: currentTables,
	plugins: [],
});
const beforeTables: Record<
	string,
	(typeof currentTables)[keyof typeof currentTables]
> = {};
for (const [key, table] of Object.entries(currentTables)) {
	if (table.name === "refund_parties") continue;
	if (table.name === "payment_attempts") {
		beforeTables[key] = previousTables.paymentAttemptSchema!;
	} else if (table.name === "payment_receipts") {
		beforeTables[key] = previousTables.paymentReceiptSchema!;
	} else {
		beforeTables[key] = table;
	}
}
const beforePayerRetentionSchema = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: beforeTables,
	plugins: [],
});
const schemaTables = new Set(fullSchema.tables.map((table) => table.name));
const STEPS = [payerRetention] as const;

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"payer retention migration step on %s",
	(engine) => {
		let db: MigratedDatabase;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, beforePayerRetentionSchema);
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("adds payer_removed_at columns and indexes to payment_attempts and payment_receipts, creates refund_parties, records 2026-11-26-08-payer-retention, and plans nothing on a second migrate", async () => {
			const preCustomerId = randomUUID();
			const preIntentId = randomUUID();
			const preAttemptId = randomUUID();
			const preReceiptId = randomUUID();
			const preTime = new Date("2026-11-20T10:00:00Z");

			await db.insert("customers", {
				id: preCustomerId,
				email: `pre-mig-${preCustomerId.slice(0, 8)}@example.com`,
				first_name: "Amina",
				phone_number: "+254700400001",
			});
			await db.insert("payment_intents", {
				id: preIntentId,
				customer_id: preCustomerId,
				amount: 10_000,
				currency: "USD",
				status: "SUCCEEDED",
				completed_at: preTime,
				idempotency_key: `idem-${preIntentId}`,
			});
			await db.insert("payment_receipts", {
				id: preReceiptId,
				provider: "DARAJA",
				provider_transaction_id: `tx_${preReceiptId.slice(0, 8)}`,
				payment_reference: `ref_${preReceiptId.slice(0, 8)}`,
				amount: 10_000,
				currency: "USD",
				provider_transaction_time: "20261120100000",
				provider_recorded_at: preTime,
				receiver_account_id: "0xmerchant",
				payer_phone_number: "",
				payer_is_masked: false,
				payment_intent_id: preIntentId,
				raw_payload: "{}",
				simulated: false,
				status: "SETTLED",
				status_changes: "[]",
				network: "base",
				asset_id: "usdc",
				asset_amount: "100000000",
				payer_type: "address",
				payer_identifier: "0x52908400098527886E0F7030069857D2E4169EE7",
				account: "0xmerchant",
				occurred_at: preTime,
				settled_at: preTime,
			});
			await db.insert("payment_attempts", {
				id: preAttemptId,
				payment_intent_id: preIntentId,
				provider: "DARAJA",
				network: "base",
				account: "0xmerchant",
				flow: "PAYER_TRANSFER",
				status: "SUCCEEDED",
				amount: 10_000,
				currency: "USD",
				asset_id: "usdc",
				asset_symbol: "USDC",
				asset_decimals: 6,
				asset_unit: "USD",
				asset_amount: "100000000",
				payer_type: "address",
				payer_identifier: "0x52908400098527886E0F7030069857D2E4169EE7",
				receipt_id: preReceiptId,
			});

			const plan = await db.plan();
			expect(plan.upToDate).toBe(false);
			await db.apply(plan);

			const applied = await db.withConnection((query) =>
				runPendingSteps(
					{
						query,
						dialect: db.dialect,
						steps: STEPS,
						schemaTables,
						rerun: "senly migrate",
					},
					"after_diff",
				),
			);
			expect(applied).toEqual(["2026-11-26-08-payer-retention"]);

			const secondPlan = await db.plan();
			expect(secondPlan.upToDate).toBe(true);
			const secondRun = await db.withConnection((query) =>
				runPendingSteps(
					{
						query,
						dialect: db.dialect,
						steps: STEPS,
						schemaTables,
						rerun: "senly migrate",
					},
					"after_diff",
				),
			);
			expect(secondRun).toEqual([]);

			const existingAttempt = (
				await db.select("payment_attempts", { id: preAttemptId })
			)[0];
			expect(existingAttempt?.payer_removed_at).toBeNull();
			const existingReceipt = (
				await db.select("payment_receipts", { id: preReceiptId })
			)[0];
			expect(existingReceipt?.payer_removed_at).toBeNull();

			const refundId = randomUUID();
			const wallet = "0x52908400098527886E0F7030069857D2E4169EE7";
			await db.insert("refunds", {
				id: refundId,
				payment_intent_id: preIntentId,
				customer_id: preCustomerId,
				provider: "DARAJA",
				amount: 10_000,
				currency: "USD",
				status: "SUCCEEDED",
				succeeded_at: new Date("2026-11-26T10:00:00Z"),
				reason: "REQUESTED_BY_CUSTOMER",
				idempotency_key: `ref-${refundId}`,
			});

			const partyId = randomUUID();
			await db.insert("refund_parties", {
				id: partyId,
				refund_id: refundId,
				role: "destination",
				payer_type: "address",
				payer_identifier: wallet,
				payer_hash: "a".repeat(64),
			});

			await expect(
				db
					.insert("refund_parties", {
						id: randomUUID(),
						refund_id: refundId,
						role: "destination",
						payer_type: "address",
						payer_identifier: wallet,
					})
					.catch((error) => {
						throw classifyRefusal(error).kind;
					}),
			).rejects.toBe("unique");

			await db.withConnection(async (query) => {
				const placeholder = db.dialect === "postgres" ? "$1" : "?";
				await query(`delete from refund_parties where id = ${placeholder}`, [
					partyId,
				]);
			});
		}, 120_000);
	},
);

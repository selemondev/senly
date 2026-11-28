import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { diffSchema, introspect } from "@senly/schema/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SENLY_TABLES_VERSION, senlySchema } from "@/core/db/schema";
import { reconcileInflowsWithQuery } from "@/core/ledger/ledger-reconciliation";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import type { Database } from "../../src/commands/database";
import { runChecks } from "../../src/commands/doctor";
import { pendingSteps, runPendingSteps } from "../../src/migrations/run-steps";
import { paymentReceiptAllocationsBackfill } from "../../src/migrations/steps/2026-11-26-03-payment-receipt-allocations";

const BIG_AMOUNT = 3_000_000_000;

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"2026-11-26-03-payment-receipt-allocations after_diff step on %s",
	(engine) => {
		let db: MigratedDatabase;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout([]));
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("backfills settled_amount, settled_currency, and payment_receipt_allocations resumable after interruption and plans nothing on a second migrate", async () => {
			const customerId = randomUUID();
			const intentOneId = randomUUID();
			const intentTwoId = randomUUID();
			const attemptOneId = randomUUID();
			const attemptTwoId = randomUUID();
			const receiptOneId = randomUUID();
			const receiptTwoId = randomUUID();
			const unmatchedReceiptId = randomUUID();
			const detectedReceiptId = randomUUID();
			const now = new Date("2026-11-10T10:00:00.000Z");
			const occurredAt = new Date("2026-11-10T09:00:00.000Z");
			const settledAt = new Date("2026-11-10T09:30:00.000Z");

			await db.insert("customers", {
				id: customerId,
				email: `alloc-${customerId}@example.com`,
				first_name: "Alloc",
				balance: 0,
				created_at: now,
				updated_at: now,
			});

			for (const [intentId, amount] of [
				[intentOneId, 15_000],
				[intentTwoId, BIG_AMOUNT],
			] as const) {
				await db.insert("payment_intents", {
					id: intentId,
					customer_id: customerId,
					amount,
					currency: "KES",
					status: "SUCCEEDED",
					completed_at: settledAt,
					created_at: occurredAt,
					updated_at: settledAt,
				});
			}

			for (const [attemptId, intentId, amount] of [
				[attemptOneId, intentOneId, 15_000],
				[attemptTwoId, intentTwoId, BIG_AMOUNT],
			] as const) {
				await db.insert("payment_attempts", {
					id: attemptId,
					payment_intent_id: intentId,
					provider: "DARAJA",
					network: "mpesa",
					account: "174379",
					flow: "UNSOLICITED",
					status: "SUCCEEDED",
					amount,
					currency: "KES",
					asset_id: "KES",
					asset_symbol: "KES",
					asset_decimals: 2,
					asset_unit: "KES",
					asset_amount: String(amount),
					asset_offset: "0",
					asset_amount_received: String(amount),
					created_at: occurredAt,
					updated_at: settledAt,
				});
			}

			interface ReceiptSeedOverrides {
				id: string;
				provider_transaction_id: string;
				amount: number;
				asset_amount: string;
				status: string;
				payment_intent_id?: string | null;
				settled_at?: Date | string | null;
				settled_amount?: number | null;
				settled_currency?: string | null;
				updated_at?: Date | string;
			}

			const baseReceipt = (overrides: ReceiptSeedOverrides) => ({
				provider: "DARAJA",
				payment_reference: "INV-0001",
				currency: "KES",
				provider_transaction_time: "20261125090000",
				provider_recorded_at: occurredAt,
				receiver_account_id: "174379",
				payer_phone_number: "254708374149",
				payer_is_masked: false,
				raw_payload: JSON.stringify({}),
				simulated: false,
				status_changes: JSON.stringify([]),
				network: "mpesa",
				asset_id: "KES",
				account: "174379",
				occurred_at: occurredAt,
				created_at: occurredAt,
				updated_at: settledAt,
				...overrides,
			});

			await db.insert(
				"payment_receipts",
				baseReceipt({
					id: receiptOneId,
					provider_transaction_id: `R1-${receiptOneId.slice(0, 8)}`,
					amount: 15_000,
					asset_amount: "15000",
					payment_intent_id: intentOneId,
					status: "SETTLED",
					settled_at: settledAt,
					settled_amount: null,
					settled_currency: null,
				}),
			);
			await db.insert(
				"payment_receipts",
				baseReceipt({
					id: receiptTwoId,
					provider_transaction_id: `R2-${receiptTwoId.slice(0, 8)}`,
					amount: BIG_AMOUNT,
					asset_amount: String(BIG_AMOUNT),
					payment_intent_id: intentTwoId,
					status: "SETTLED",
					settled_at: settledAt,
					settled_amount: null,
					settled_currency: null,
				}),
			);
			await db.insert(
				"payment_receipts",
				baseReceipt({
					id: unmatchedReceiptId,
					provider_transaction_id: `R3-${unmatchedReceiptId.slice(0, 8)}`,
					amount: 5_000,
					asset_amount: "5000",
					payment_intent_id: null,
					status: "UNMATCHED",
					settled_at: null,
					settled_amount: null,
					settled_currency: null,
				}),
			);
			await db.insert(
				"payment_receipts",
				baseReceipt({
					id: detectedReceiptId,
					provider_transaction_id: `R4-${detectedReceiptId.slice(0, 8)}`,
					amount: 7_500,
					asset_amount: "7500",
					payment_intent_id: null,
					status: "DETECTED",
					settled_at: null,
					settled_amount: null,
					settled_currency: null,
				}),
			);

			expect(
				await paymentReceiptAllocationsBackfill.isApplied(db.query, db.dialect),
			).toBe(false);

			const partialWindow = {
				after: "00000000-0000-0000-0000-000000000000",
				upTo: "ffffffff-ffff-ffff-ffff-ffffffffffff",
			};
			const statements = paymentReceiptAllocationsBackfill.statements(
				db.dialect,
				partialWindow,
			);
			await db.query(statements[0]!.sql, statements[0]!.params ?? []);
			expect(
				await paymentReceiptAllocationsBackfill.isApplied(db.query, db.dialect),
			).toBe(false);

			const runContext = {
				query: db.query,
				dialect: db.dialect,
				steps: [paymentReceiptAllocationsBackfill],
				schemaTables: new Set(paymentReceiptAllocationsBackfill.tables),
				rerun: "npx @senly/cli migrate",
			};
			const applied = await runPendingSteps(runContext, "after_diff");
			expect(applied).toEqual([paymentReceiptAllocationsBackfill.id]);
			expect(
				await paymentReceiptAllocationsBackfill.isApplied(db.query, db.dialect),
			).toBe(true);

			const r1 = (
				await db.select("payment_receipts", { id: receiptOneId })
			)[0]!;
			const r2 = (
				await db.select("payment_receipts", { id: receiptTwoId })
			)[0]!;
			const r3 = (
				await db.select("payment_receipts", { id: unmatchedReceiptId })
			)[0]!;
			const r4 = (
				await db.select("payment_receipts", { id: detectedReceiptId })
			)[0]!;
			expect(Number(r1.settled_amount)).toBe(15_000);
			expect(r1.settled_currency).toBe("KES");
			expect(Number(r2.settled_amount)).toBe(BIG_AMOUNT);
			expect(r2.settled_currency).toBe("KES");
			expect(r3.settled_amount).toBeNull();
			expect(r3.settled_currency).toBeNull();
			expect(r4.settled_amount).toBeNull();
			expect(r4.settled_currency).toBeNull();

			const alloc1 = await db.select("payment_receipt_allocations", {
				receipt_id: receiptOneId,
			});
			const alloc2 = await db.select("payment_receipt_allocations", {
				receipt_id: receiptTwoId,
			});
			expect(alloc1).toHaveLength(1);
			expect(alloc1[0]).toMatchObject({
				receipt_id: receiptOneId,
				payment_intent_id: intentOneId,
				attempt_id: attemptOneId,
				currency: "KES",
			});
			expect(Number(alloc1[0]!.amount)).toBe(15_000);
			expect(alloc2).toHaveLength(1);
			expect(alloc2[0]).toMatchObject({
				receipt_id: receiptTwoId,
				payment_intent_id: intentTwoId,
				attempt_id: attemptTwoId,
				currency: "KES",
			});
			expect(Number(alloc2[0]!.amount)).toBe(BIG_AMOUNT);

			expect(
				await db.select("payment_receipt_allocations", {
					receipt_id: unmatchedReceiptId,
				}),
			).toEqual([]);
			expect(
				await db.select("payment_receipt_allocations", {
					receipt_id: detectedReceiptId,
				}),
			).toEqual([]);

			const secondPending = await pendingSteps(runContext);
			expect(secondPending).toEqual([]);
			const live = await introspect({ dialect: db.dialect, query: db.query });
			const secondPlan = diffSchema({
				schema: senlySchema,
				live,
				dialect: db.dialect,
			});
			expect(secondPlan.upToDate).toBe(true);

			const quote = (name: string) =>
				db.dialect === "postgres" ? `"${name}"` : `\`${name}\``;
			const param = db.dialect === "postgres" ? "$1" : "?";
			await expect(
				db.query(
					`update ${quote("payment_receipt_allocations")} set ${quote("amount")} = 1 where ${quote("receipt_id")} = ${param}`,
					[receiptOneId],
				),
			).rejects.toThrow();
			await expect(
				db.query(
					`delete from ${quote("payment_receipt_allocations")} where ${quote("receipt_id")} = ${param}`,
					[receiptOneId],
				),
			).rejects.toThrow();
		}, 120_000);

		it("reconciles inflows in UTC and runs senly doctor receipts check cleanly", async () => {
			const customerId = randomUUID();
			const intentId = randomUUID();
			const receiptId = randomUUID();
			const allocationId = randomUUID();
			const groupId = randomUUID();
			const utcBoundary = new Date("2026-11-23T23:59:59.000Z");
			const referenceNow = new Date("2026-11-26T08:00:00.000Z");

			await db.insert("customers", {
				id: customerId,
				email: `reconcile-${customerId.slice(0, 8)}@example.com`,
				first_name: "Reconcile",
				phone_number: `+2547${customerId.replace(/-/g, "").slice(0, 8)}`,
				created_at: utcBoundary,
				updated_at: utcBoundary,
			});
			await db.insert("payment_intents", {
				id: intentId,
				customer_id: customerId,
				amount: 12_500,
				currency: "KES",
				status: "SUCCEEDED",
				completed_at: utcBoundary,
				created_at: utcBoundary,
				updated_at: utcBoundary,
			});
			await db.insert("payment_receipts", {
				id: receiptId,
				provider: "DARAJA",
				provider_transaction_id: `RCPT-UTC-${receiptId.slice(0, 8)}`,
				payment_reference: "INV-UTC-1",
				amount: 12_500,
				currency: "KES",
				provider_transaction_time: "20261123235959",
				provider_recorded_at: utcBoundary,
				receiver_account_id: "174379",
				payer_phone_number: "254708374149",
				payer_is_masked: false,
				payment_intent_id: intentId,
				raw_payload: JSON.stringify({}),
				simulated: false,
				status: "SETTLED",
				status_changes: JSON.stringify([]),
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "12500",
				account: "174379",
				occurred_at: utcBoundary,
				settled_at: utcBoundary,
				settled_amount: 12_500,
				settled_currency: "KES",
				created_at: utcBoundary,
				updated_at: utcBoundary,
			});
			await db.insert("payment_receipt_allocations", {
				id: allocationId,
				receipt_id: receiptId,
				payment_intent_id: intentId,
				attempt_id: null,
				amount: 12_500,
				currency: "KES",
				created_at: utcBoundary,
			});
			await db.insert("ledger_entries", {
				id: randomUUID(),
				entry_group_id: groupId,
				account: "PROVIDER_CLEARING",
				direction: "DEBIT",
				amount: 12_500,
				currency: "KES",
				source_type: "payment_intent",
				source_id: intentId,
				provider: "DARAJA",
				created_at: utcBoundary,
			});
			await db.insert("ledger_entries", {
				id: randomUUID(),
				entry_group_id: groupId,
				account: "REVENUE",
				direction: "CREDIT",
				amount: 12_500,
				currency: "KES",
				source_type: "payment_intent",
				source_id: intentId,
				provider: null,
				created_at: utcBoundary,
			});

			const rows = await reconcileInflowsWithQuery(db.query, db.dialect, {
				from: new Date("2026-11-23T00:00:00.000Z"),
				to: new Date("2026-11-25T00:00:00.000Z"),
			});
			const dayRow = rows.find((row) => row.day === "2026-11-23");
			expect(dayRow).toMatchObject({
				provider: "DARAJA",
				network: "mpesa",
				assetId: "KES",
				currency: "KES",
				day: "2026-11-23",
				settled: 12_500,
				clearingDebits: 12_500,
				difference: 0,
			});

			const runDoctor = async () => {
				const dir = await mkdtemp(join(tmpdir(), "senly-doctor-engine-"));
				const registryModule = resolve(
					import.meta.dirname,
					"../../../senly/src/schema-registry/index.ts",
				);
				try {
					await writeFile(
						join(dir, "billing.ts"),
						`import { compileSenlySchemaAtVersion } from ${JSON.stringify(registryModule)};\nexport const billing = { $schema: compileSenlySchemaAtVersion(${JSON.stringify(SENLY_TABLES_VERSION)}), options: { database: {} } };\n`,
					);
					const database: Database = {
						dialect: db.dialect,
						query: db.query,
						withConnection: async (fn) => fn(db.query),
						close: async () => {},
					};
					const checks = await runChecks({
						cwd: dir,
						config: join(dir, "billing.ts"),
						deps: { openDatabase: async () => database, now: referenceNow },
					});
					const schemaCheck = checks.find((check) => check.id === "schema");
					expect(schemaCheck?.status).toBe("pass");
					return checks.find((check) => check.id === "receipts")!;
				} finally {
					await rm(dir, { recursive: true, force: true });
				}
			};

			const passing = await runDoctor();
			expect(passing.status).toBe("pass");

			const orphanGroupId = randomUUID();
			const orphanIntentId = randomUUID();
			await db.insert("ledger_entries", {
				id: randomUUID(),
				entry_group_id: orphanGroupId,
				account: "PROVIDER_CLEARING",
				direction: "DEBIT",
				amount: 3_000,
				currency: "KES",
				source_type: "payment_intent",
				source_id: orphanIntentId,
				provider: "DARAJA",
				created_at: new Date("2026-11-24T12:00:00.000Z"),
			});
			await db.insert("ledger_entries", {
				id: randomUUID(),
				entry_group_id: orphanGroupId,
				account: "REVENUE",
				direction: "CREDIT",
				amount: 3_000,
				currency: "KES",
				source_type: "payment_intent",
				source_id: orphanIntentId,
				provider: null,
				created_at: new Date("2026-11-24T12:00:00.000Z"),
			});

			const failing = await runDoctor();
			expect(failing.status).toBe("fail");
			expect(
				failing.findings?.some(
					(finding) => finding.code === "inflow_difference",
				),
			).toBe(true);
		}, 120_000);
	},
);

import { randomUUID } from "node:crypto";

import type { QueryFn } from "@senly/schema/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	refusalOf,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import { runPendingSteps } from "../../src/migrations/run-steps";
import {
	paymentReceiptColumns,
	paymentReceiptKey,
	paymentReceiptStatusBackfill,
} from "../../src/migrations/steps/2026-11-24-01-payment-receipt-status";
import { dropIntentProviderColumns } from "../../src/migrations/steps/2026-11-26-02-drop-intent-provider-columns";
import { receiptNeutralColumns } from "../../src/migrations/steps/2026-11-28-14-receipt-neutral-columns";
import { schemaBeforeReceiptStatus } from "./receipt-before-schema";

const STEPS = [
	paymentReceiptColumns,
	paymentReceiptStatusBackfill,
	paymentReceiptKey,
	dropIntentProviderColumns,
	receiptNeutralColumns,
];
const WRITE = /^\s*(alter|update|insert|create|drop)\b/i;
const VERIFICATION = JSON.stringify({
	verification: { reason: "pull", confirmations: [] },
});
const FOUR_BYTE = "😀";
const BULK_ROWS = 2_001;

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"the payment receipt status steps on %s",
	(engine) => {
		let db: MigratedDatabase;
		const dialect = engine === "postgres:16" ? "postgres" : "mysql";
		const completedAt = new Date("2026-11-20T09:00:00.000Z");
		const ids = {
			customer: randomUUID(),
			stkOnly: randomUUID(),
			stkWithoutNumber: randomUUID(),
			subShilling: randomUUID(),
			stkWithC2B: randomUUID(),
			stkByReceiptNumber: randomUUID(),
			linkedUnverified: randomUUID(),
			numberUnverified: randomUUID(),
			unverified: randomUUID(),
			verified: randomUUID(),
			credited: randomUUID(),
		};

		const insertIntent = (
			id: string,
			checkoutRequestId: string,
			receiptNumber: string | null,
			amount = 150_000,
		) =>
			db.insert("payment_intents", {
				currency: "KES",
				id,
				customer_id: ids.customer,
				amount,
				phone_number: "254708374149",
				payment_provider: "DARAJA",
				status: "SUCCEEDED",
				provider_transaction_id: checkoutRequestId,
				provider_metadata: JSON.stringify(
					receiptNumber === null
						? { checkout_request_id: checkoutRequestId }
						: {
								checkout_request_id: checkoutRequestId,
								provider_receipt_number: receiptNumber,
							},
				),
				completed_at: completedAt,
			});

		const insertReceipt = (
			id: string,
			receiptNumber: string,
			fields: { raw_payload: string; payment_intent_id?: string },
		) =>
			db.insert("payment_receipts", {
				currency: "KES",
				id,
				provider: "DARAJA",
				provider_transaction_id: receiptNumber,
				payment_reference: "INV-1",
				amount: 150_000,
				provider_transaction_time: "20261120120000",
				provider_recorded_at: completedAt,
				receiver_account_id: "600000",
				payer_phone_number: "254708374149",
				normalized_payer_phone_number: "254708374149",
				...fields,
			});

		const receiptsNumbered = async (receiptNumber: string) =>
			(
				await db.select("payment_receipts", {
					provider_transaction_id: receiptNumber,
				})
			).map((row) => ({
				id: row.id,
				status: row.status,
				payment_intent_id: row.payment_intent_id,
			}));

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaBeforeReceiptStatus);
			await db.insert("customers", {
				id: ids.customer,
				first_name: "Amina",
				email: `${ids.customer}@example.com`,
			});
			await insertIntent(ids.stkOnly, "ws_CO_0001", "STK0000001");
			await insertIntent(ids.stkWithoutNumber, "ws_CO_0002", null);
			await insertIntent(ids.subShilling, "ws_CO_0005", "STK0000002", 150_050);
			await insertIntent(ids.stkWithC2B, "ws_CO_0003", "C2B0000001");
			await insertIntent(ids.stkByReceiptNumber, "ws_CO_0004", "C2B0000002");
			await insertReceipt(ids.linkedUnverified, "C2B0000001", {
				payment_intent_id: ids.stkWithC2B,
				raw_payload: VERIFICATION,
			});
			await insertReceipt(ids.numberUnverified, "C2B0000002", {
				raw_payload: VERIFICATION,
			});
			await insertReceipt(ids.unverified, "C2B0000003", {
				raw_payload: VERIFICATION,
			});
			await insertReceipt(ids.verified, "C2B0000004", {
				raw_payload: JSON.stringify({ verification: null }),
			});
			await insertReceipt(ids.credited, "C2B0000005", {
				raw_payload: "{}",
			});
			await db.insert("customer_balance_transactions", {
				currency: "KES",
				id: randomUUID(),
				customer_id: ids.customer,
				amount: 150_000,
				ending_balance: 150_000,
				type: "PAYMENT_RECEIPT",
				payment_receipt_id: ids.credited,
			});
			const bulk = Array.from(
				{ length: BULK_ROWS },
				(_, index) =>
					`('KES', '${randomUUID()}', 'DARAJA', 'BULK${String(index).padStart(6, "0")}', 'INV-1', 100, '20261120120000', '2026-11-20 09:00:00', '600000', '254708374149', '{}')`,
			);
			await db.query(
				`insert into payment_receipts (currency, id, provider, provider_transaction_id, payment_reference, amount, provider_transaction_time, provider_recorded_at, receiver_account_id, payer_phone_number, raw_payload) values ${bulk.join(", ")}`,
			);
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("finishes after a kill following every statement", async () => {
			let kills = 0;
			let failure = "";
			const killing: QueryFn = async (sql, params) => {
				const result = await db.query(sql, params).catch((error: Error) => {
					failure = `${String(error)} while running ${sql}`;
					throw error;
				});
				if (WRITE.test(sql) && !sql.includes("senly_migrations")) {
					throw new Error("killed after the statement");
				}
				return result;
			};
			const run = (query: QueryFn) =>
				runPendingSteps(
					{
						query,
						dialect,
						steps: STEPS,
						schemaTables: new Set(STEPS.flatMap((step) => step.tables)),
						rerun: "npx @senly/cli migrate",
					},
					"before_diff",
				);
			for (;;) {
				try {
					await run(killing);
					break;
				} catch {
					kills += 1;
					expect(kills, failure).toBeLessThan(50);
				}
			}
			expect(kills).toBeGreaterThanOrEqual(10);
			for (const step of STEPS) {
				expect(await step.isApplied(db.query, dialect)).toBe(true);
			}
			expect(await run(db.query)).toEqual([]);
			await db.apply(await db.plan());
		}, 300_000);

		it("leaves nothing for the schema diff to plan", async () => {
			const plan = await db.plan();
			expect(
				plan.statements.filter((entry) => entry.kind !== "registry"),
			).toEqual([]);
			expect(plan.refusals).toEqual([]);
		}, 120_000);

		it("settles linked and credited receipts, keeps unverified ones detected and leaves the rest unmatched", async () => {
			const statusOf = async (id: string) =>
				(await db.select("payment_receipts", { id }))[0]?.status;
			expect({
				linkedUnverified: await statusOf(ids.linkedUnverified),
				numberUnverified: await statusOf(ids.numberUnverified),
				unverified: await statusOf(ids.unverified),
				verified: await statusOf(ids.verified),
				credited: await statusOf(ids.credited),
			}).toEqual({
				linkedUnverified: "SETTLED",
				numberUnverified: "SETTLED",
				unverified: "DETECTED",
				verified: "UNMATCHED",
				credited: "SETTLED",
			});
			const [verified] = await db.select("payment_receipts", {
				id: ids.verified,
			});
			expect({
				network: verified?.network,
				asset_id: verified?.asset_id,
				asset_amount: verified?.asset_amount,
				account: verified?.account,
				payer_type: verified?.payer_type,
				payer_identifier: verified?.payer_identifier,
				settled_at: verified?.settled_at,
			}).toEqual({
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "150000",
				account: "600000",
				payer_type: "phone",
				payer_identifier: "254708374149",
				settled_at: null,
			});
		});

		it("fills every row across more than one batch", async () => {
			const counts = (
				await db.query(
					"select status, count(*) as total from payment_receipts where provider_transaction_id like 'BULK%' group by status",
				)
			).rows.map((row) => [row.status, Number(row.total)]);
			expect(counts).toEqual([["UNMATCHED", BULK_ROWS]]);
		});

		it("gives every succeeded intent with an M-PESA receipt number exactly one settled receipt and the others none", async () => {
			for (const receiptNumber of [
				"STK0000001",
				"STK0000002",
				"C2B0000001",
				"C2B0000002",
			]) {
				const rows = await receiptsNumbered(receiptNumber);
				expect(
					rows.map((row) => row.status),
					receiptNumber,
				).toEqual(["SETTLED"]);
			}
			expect({
				stkOnly: await receiptsNumbered("STK0000001"),
				stkWithC2B: await receiptsNumbered("C2B0000001"),
				stkByReceiptNumber: await receiptsNumbered("C2B0000002"),
				withoutNumber: await db.select("payment_receipts", {
					payment_intent_id: ids.stkWithoutNumber,
				}),
				checkoutIds: [
					...(await receiptsNumbered("ws_CO_0001")),
					...(await receiptsNumbered("ws_CO_0002")),
					...(await receiptsNumbered("ws_CO_0003")),
					...(await receiptsNumbered("ws_CO_0004")),
					...(await receiptsNumbered("ws_CO_0005")),
				],
			}).toEqual({
				stkOnly: [
					{
						id: ids.stkOnly,
						status: "SETTLED",
						payment_intent_id: ids.stkOnly,
					},
				],
				stkWithC2B: [
					{
						id: ids.linkedUnverified,
						status: "SETTLED",
						payment_intent_id: ids.stkWithC2B,
					},
				],
				stkByReceiptNumber: [
					{
						id: ids.numberUnverified,
						status: "SETTLED",
						payment_intent_id: null,
					},
				],
				withoutNumber: [],
				checkoutIds: [],
			});
			const [stk] = await db.select("payment_receipts", { id: ids.stkOnly });
			expect({
				payment_reference: stk?.payment_reference,
				asset_amount: stk?.asset_amount,
				provider_transaction_time: stk?.provider_transaction_time,
			}).toEqual({
				payment_reference: "STK0000001",
				asset_amount: "150000",
				provider_transaction_time: "20261120120000",
			});
		});

		it("records what M-PESA charged, rounded up to whole shillings", async () => {
			const [stk] = await db.select("payment_receipts", {
				id: ids.subShilling,
			});
			expect([Number(stk?.amount), stk?.asset_amount]).toEqual([
				150_100,
				"150100",
			]);
		});

		it("builds the provider, network and receipt key with every key column at full length", async () => {
			const full = (length: number) => FOUR_BYTE.repeat(length);
			const row = {
				provider: full(50),
				provider_transaction_id: full(255),
				payment_reference: "INV-2",
				amount: 100,
				provider_transaction_time: "20261120120000",
				payer_phone_number: "254708374149",
				raw: JSON.stringify({}),
				status: "DETECTED",
				status_changes: JSON.stringify([]),
				network: full(64),
				asset_id: full(128),
				asset_amount: "99999999999999999999999999999999999999",
				account: full(128),
				occurred_at: completedAt,
			};
			await db.insert("payment_receipts", {
				currency: "KES",
				id: randomUUID(),
				...row,
			});
			const [stored] = await db.select("payment_receipts", {
				provider_transaction_id: row.provider_transaction_id,
			});
			expect([stored?.network, stored?.asset_id, stored?.account]).toEqual([
				row.network,
				row.asset_id,
				row.account,
			]);
			expect(
				(
					await refusalOf(
						db.insert("payment_receipts", {
							currency: "KES",
							id: randomUUID(),
							...row,
						}),
					)
				).kind,
			).toBe("unique");
			await db.insert("payment_receipts", {
				currency: "KES",
				id: randomUUID(),
				...row,
				network: full(63),
			});
		});
	},
);

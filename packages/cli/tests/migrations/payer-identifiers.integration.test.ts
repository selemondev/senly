import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	refusalOf,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import { runPendingSteps } from "../../src/migrations/run-steps";
import { payerIdentifiers } from "../../src/migrations/steps/2026-11-23-02-payer-identifiers";
import { schemaBeforePayerIdentifiers } from "./payer-before-schema";

const PHONE = "+254708374149";

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"the payer identifiers step on %s",
	(engine) => {
		let db: MigratedDatabase;
		const dialect = engine === "postgres:16" ? "postgres" : "mysql";
		const statements = payerIdentifiers.statements(dialect, null);
		const ids = {
			customer: randomUUID(),
			live: randomUUID(),
			deleted: randomUUID(),
			payout: randomUUID(),
			receipt: randomUUID(),
		};
		const succeededAt = new Date("2026-11-20T09:00:00.000Z");

		const columnNames = async (table: string) =>
			(
				await db.query(
					`select column_name as name from information_schema.columns where table_schema = ${dialect === "postgres" ? "current_schema()" : "database()"} and table_name = '${table}'`,
				)
			).rows.map((row) => String(row.name));

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaBeforePayerIdentifiers);
			await db.insert("customers", {
				id: ids.customer,
				first_name: "Amina",
				email: `${ids.customer}@example.com`,
			});
			await db.insert("payment_methods", {
				id: ids.live,
				customer_id: ids.customer,
				payment_provider: "DARAJA",
				phone_number: PHONE,
				is_default: true,
			});
			await db.insert("payment_methods", {
				id: ids.deleted,
				customer_id: ids.customer,
				payment_provider: "DARAJA",
				phone_number: PHONE,
				deleted: true,
				deleted_at: succeededAt,
			});
			await db.insert("payouts", {
				currency: "KES",
				id: ids.payout,
				customer_id: ids.customer,
				amount: 20_000,
				status: "SUCCEEDED",
				succeeded_at: succeededAt,
				phone_number: "254708374149",
				originator_conversation_id: randomUUID(),
				provider: "DARAJA",
			});
			await db.insert("payment_receipts", {
				currency: "KES",
				id: ids.receipt,
				provider: "DARAJA",
				provider_transaction_id: "SKL0000001",
				payment_reference: "INV-1",
				amount: 150_000,
				provider_transaction_time: "20261120090000",
				provider_recorded_at: succeededAt,
				receiver_account_id: "600000",
				payer_phone_number: "2547 ***** 149",
				payer_phone_number_is_masked: true,
				raw_payload: "{}",
				status: "SETTLED",
				status_changes: "[]",
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "150000",
				account: "600000",
				occurred_at: succeededAt,
			});
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("moves each phone number into a phone payer, renames the columns and finishes on a re-run after a kill", async () => {
			expect(await payerIdentifiers.isApplied(db.query, dialect)).toBe(false);
			for (const statement of statements.slice(0, 3)) {
				await db.query(statement.sql);
			}
			expect(await statements[2]?.done?.(db.query)).toBe(true);
			expect(await payerIdentifiers.isApplied(db.query, dialect)).toBe(false);

			expect(
				await runPendingSteps(
					{
						query: db.query,
						dialect,
						steps: [payerIdentifiers],
						schemaTables: new Set(payerIdentifiers.tables),
						rerun: "npx @senly/cli migrate",
					},
					"before_diff",
				),
			).toEqual([payerIdentifiers.id]);
			expect(await payerIdentifiers.isApplied(db.query, dialect)).toBe(true);

			expect(await columnNames("payment_methods")).not.toContain(
				"phone_number",
			);
			const methods = await Promise.all(
				[ids.live, ids.deleted].map(async (id) => {
					const [row] = await db.select("payment_methods", { id });
					return [row?.payer_type, row?.payer_identifier, row?.payer_hash];
				}),
			);
			expect(methods).toEqual([
				["phone", PHONE, null],
				["phone", PHONE, null],
			]);

			const [payout] = await db.select("payouts", { id: ids.payout });
			expect(payout?.recipient_identifier).toBe("254708374149");
			expect(await columnNames("payouts")).not.toContain("phone_number");

			const [receipt] = await db.select("payment_receipts", {
				id: ids.receipt,
			});
			expect(Boolean(receipt?.payer_is_masked)).toBe(true);
			expect(await columnNames("payment_receipts")).not.toContain(
				"payer_phone_number_is_masked",
			);
		}, 300_000);

		it("leaves nothing for the schema diff to plan", async () => {
			expect(
				(await db.plan()).statements.filter(
					(entry) => entry.kind !== "registry",
				),
			).toEqual([]);
		}, 120_000);

		it("refuses a second live method for the same payer and keeps the payout frozen", async () => {
			expect(
				(
					await refusalOf(
						db.insert("payment_methods", {
							id: randomUUID(),
							customer_id: ids.customer,
							payment_provider: "DARAJA",
							payer_type: "phone",
							payer_identifier: PHONE,
						}),
					)
				).kind,
			).toBe("unique");
			expect(
				(
					await refusalOf(
						db.update(
							"payouts",
							{ recipient_identifier: "254700000000" },
							{ id: ids.payout },
						),
					)
				).kind,
			).toBe("guard");
		});
	},
);

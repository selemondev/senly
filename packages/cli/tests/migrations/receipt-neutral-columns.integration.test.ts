import { randomUUID } from "node:crypto";

import { column, defineTable } from "@senly/schema";
import type { TableIR } from "@senly/schema/engine";
import { buildSchema } from "@senly/schema/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SENLY_TABLES_VERSION } from "@/core/db/schema";
import { resolveSenlyTablesAtVersion } from "@/core/schema-registry";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import { CliError } from "../../src/core/errors";
import { runPendingSteps } from "../../src/migrations/run-steps";
import { receiptNeutralColumns } from "../../src/migrations/steps/2026-11-28-14-receipt-neutral-columns";

const released = defineTable("released", {
	type: column
		.enum("type", ["PAYMENT", "REFUND"] as const, {
			enumName: "transaction_type",
		})
		.default("PAYMENT")
		.notNull(),
	providerRecordedAt: column.timestamptz("provider_recorded_at").notNull(),
	receiverAccountId: column
		.string("receiver_account_id", { length: 50 })
		.notNull(),
	rawPayload: column.json("raw_payload").notNull(),
	raw: column.json("raw"),
}).columns;

const current = resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables;
const irOf = (name: string): TableIR => {
	const builder = current[name];
	if (builder === undefined || !("$ir" in builder)) {
		throw new Error(`No table builder named ${name}`);
	}
	return builder.$ir();
};
const transactions = irOf("transactionSchema");
const receipts = irOf("paymentReceiptSchema");
const releasedSchema = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: {
		...current,
		transactionSchema: {
			...transactions,
			columns: { ...transactions.columns, type: released.type },
		},
		paymentReceiptSchema: {
			...receipts,
			columns: {
				...receipts.columns,
				providerRecordedAt: released.providerRecordedAt,
				receiverAccountId: released.receiverAccountId,
				rawPayload: released.rawPayload,
				raw: released.raw,
			},
		},
	},
	plugins: [],
});

const AT = new Date("2026-11-27T09:00:00.000Z");
const PAYLOAD = {
	callback: { trans_id: "SKL0000001", msisdn: "254708374149" },
	verification: { reason: "pull", confirmations: [] },
};

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"the receipt neutral columns step on %s",
	(engine) => {
		let db: MigratedDatabase;
		const dialect = engine === "postgres:16" ? "postgres" : "mysql";
		const q = (name: string) =>
			dialect === "postgres" ? `"${name}"` : `\`${name}\``;
		const customerId = randomUUID();
		const intentId = randomUUID();
		const ids = {
			copied: randomUUID(),
			agreeing: randomUUID(),
			sameRaw: randomUUID(),
		};
		const run = () =>
			runPendingSteps(
				{
					query: db.query,
					dialect,
					steps: [receiptNeutralColumns],
					schemaTables: new Set(receiptNeutralColumns.tables),
					rerun: "npx @senly/cli migrate",
				},
				"before_diff",
			);
		const refusal = async (): Promise<string> => {
			try {
				await run();
			} catch (error) {
				if (!(error instanceof CliError)) throw error;
				expect(error.reason).toBe("migration_failed");
				return error.rows.find(([label]) => label === "Cause")?.[1] ?? "";
			}
			throw new Error("expected a CliError");
		};
		const receipt = async (
			id: string,
			fields: {
				account: string;
				receiver_account_id: string;
				raw: unknown;
			},
		) => {
			await db.insert("payment_receipts", {
				id,
				provider: "DARAJA",
				provider_transaction_id: `SKL-${id}`,
				payment_reference: "INV-1",
				amount: 150_000,
				currency: "KES",
				provider_transaction_time: "20261127090000",
				provider_recorded_at: AT,
				payer_phone_number: "254708374149",
				payer_is_masked: false,
				raw_payload: JSON.stringify(PAYLOAD),
				status: "DETECTED",
				status_changes: "[]",
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "150000",
				occurred_at: AT,
				...fields,
				raw: fields.raw === null ? null : JSON.stringify(fields.raw),
			});
		};

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, releasedSchema);
			await db.insert("customers", {
				id: customerId,
				email: `receipt-columns-${customerId.slice(0, 8)}@example.com`,
				first_name: "Amina",
				phone_number: "+254708374149",
			});
			await db.insert("payment_intents", {
				id: intentId,
				customer_id: customerId,
				amount: 150_000,
				currency: "KES",
				status: "SUCCEEDED",
				completed_at: AT,
				idempotency_key: `idem-${intentId}`,
			});
			await db.insert("transactions", {
				id: randomUUID(),
				customer_id: customerId,
				payment_intent_id: intentId,
				amount: 150_000,
				currency: "KES",
				type: "PAYMENT",
				status: "COMPLETED",
				provider: "DARAJA",
				provider_reference: "SKL0000001",
			});
			await receipt(ids.copied, {
				account: "",
				receiver_account_id: "600000",
				raw: null,
			});
			await receipt(ids.agreeing, {
				account: "600000",
				receiver_account_id: "600000",
				raw: null,
			});
			await receipt(ids.sameRaw, {
				account: "600000",
				receiver_account_id: "",
				raw: PAYLOAD,
			});
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("stops on a REFUND transaction or a receipt whose two columns disagree, naming the row and changing nothing", async () => {
			const refundId = randomUUID();
			await db.insert("transactions", {
				id: refundId,
				customer_id: customerId,
				payment_intent_id: intentId,
				amount: 50_000,
				currency: "KES",
				type: "REFUND",
				status: "COMPLETED",
				provider: "DARAJA",
				provider_reference: "SKL0000002",
			});
			expect(await refusal()).toContain(refundId);
			await db.query(
				`delete from ${q("transactions")} where ${q("id")} = '${refundId}'`,
			);

			const update = (set: string) =>
				db.query(
					`update ${q("payment_receipts")} set ${set} where ${q("id")} = '${ids.agreeing}'`,
				);
			for (const [conflict, restore] of [
				[
					`${q("occurred_at")} = ${dialect === "postgres" ? "'2026-11-27T09:00:01Z'" : "'2026-11-27 09:00:01'"}`,
					`${q("occurred_at")} = ${q("provider_recorded_at")}`,
				],
				[`${q("account")} = '700000'`, `${q("account")} = '600000'`],
				[`${q("raw")} = '{"other":true}'`, `${q("raw")} = null`],
			] as const) {
				await update(conflict);
				const cause = await refusal();
				expect(cause).toContain(ids.agreeing);
				expect(cause).toContain("hold different values");
				await update(restore);
			}
			expect(await receiptNeutralColumns.isApplied(db.query, dialect)).toBe(
				false,
			);
		}, 300_000);

		it("resumes after a kill, copies account and raw, narrows the type to PAYMENT and drops the old columns", async () => {
			const writes = receiptNeutralColumns.writes!(dialect, null);
			for (const write of writes.slice(0, 5)) {
				if (!(await write.done(db.query))) await write.run(db.query);
			}

			expect(await run()).toEqual([receiptNeutralColumns.id]);
			expect(await receiptNeutralColumns.isApplied(db.query, dialect)).toBe(
				true,
			);

			const read = async (id: string) => {
				const [row] = await db.select("payment_receipts", { id });
				const [text] = (
					await db.query(
						`select ${dialect === "postgres" ? `"raw"::text` : "cast(`raw` as char)"} as raw from ${q("payment_receipts")} where ${q("id")} = '${id}'`,
					)
				).rows;
				return {
					account: row?.account,
					raw: JSON.parse(String(text?.raw)),
					occurredAt: new Date(String(row?.occurred_at)).getTime(),
				};
			};
			for (const id of Object.values(ids)) {
				expect(await read(id)).toEqual({
					account: "600000",
					raw: PAYLOAD,
					occurredAt: AT.getTime(),
				});
			}

			const schema = dialect === "postgres" ? "current_schema()" : "database()";
			const columns = await db.query(
				`select column_name as name, is_nullable as nullable from information_schema.columns where table_schema = ${schema} and table_name = 'payment_receipts' and column_name in ('provider_recorded_at', 'receiver_account_id', 'raw_payload', 'raw')`,
			);
			expect(
				columns.rows.map((row) => [String(row.name), String(row.nullable)]),
			).toEqual([["raw", "NO"]]);
			if (dialect === "postgres") {
				const labels = await db.query(
					"select t.typname as name, e.enumlabel as label from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname like 'transaction_type%' order by e.enumsortorder",
				);
				expect(labels.rows.map((row) => [row.name, row.label])).toEqual([
					["transaction_type", "PAYMENT"],
				]);
			} else {
				const type = await db.query(
					"select column_type as type from information_schema.columns where table_schema = database() and table_name = 'transactions' and column_name = 'type'",
				);
				expect(String(type.rows[0]?.type)).toBe("enum('PAYMENT')");
			}

			expect(await run()).toEqual([]);
		}, 300_000);

		it("leaves nothing for the schema diff to plan", async () => {
			const plan = await db.plan();
			expect(
				plan.statements.filter((entry) => entry.kind !== "registry"),
			).toEqual([]);
			expect(plan.refusals).toEqual([]);
		}, 120_000);
	},
);

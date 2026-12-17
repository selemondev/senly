import { randomUUID } from "node:crypto";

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

import { pendingSteps, runPendingSteps } from "../../src/migrations/run-steps";
import { callbackReceiptLookupIndexes } from "../../src/migrations/steps/2026-11-30-10-callback-receipt-lookup-indexes";
import { callbackReceiptNumbers } from "../../src/migrations/steps/2026-11-30-11-callback-receipt-numbers";

const current = resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables;
const irOf = (builder: string): TableIR => {
	const table = current[builder];
	if (table === undefined) throw new Error(`No table builder named ${builder}`);
	return "$ir" in table ? table.$ir() : table;
};
const records = irOf("providerEventRecordSchema");
const callbacks = irOf("providerCallbackSchema");
const { providerReceiptNumber: _receipt, ...releasedRecordColumns } =
	records.columns;
const releasedSchema = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: {
		...current,
		providerEventRecordSchema: {
			...records,
			columns: releasedRecordColumns,
			indexes: records.indexes.filter(
				(entry) => entry.name !== "provider_event_records_stk_receipt_idx",
			),
		},
		providerCallbackSchema: {
			...callbacks,
			indexes: callbacks.indexes.filter(
				(entry) => entry.name !== "provider_callbacks_receipt_number_idx",
			),
		},
	},
	plugins: [],
});

const INDEXES = {
	provider_event_records_stk_receipt_idx: {
		table: "provider_event_records",
		columns: ["event_type", "provider_receipt_number"],
	},
	provider_callbacks_receipt_number_idx: {
		table: "provider_callbacks",
		columns: ["receipt_number"],
	},
};

const fullCallback = (receipt: string) =>
	JSON.stringify({
		Body: {
			stkCallback: {
				MerchantRequestID: "29115-34620561-1",
				CheckoutRequestID: "ws_CO_191220191020363925",
				ResultCode: 0,
				ResultDesc: "The service request is processed successfully.",
				CallbackMetadata: {
					Item: [
						{ Name: "Amount", Value: 1 },
						{ Name: "MpesaReceiptNumber", Value: receipt },
						{ Name: "TransactionDate", Value: 20191219102115 },
						{ Name: "PhoneNumber", Value: 254708374149 },
					],
				},
			},
		},
	});

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"the callback receipt lookup steps on %s",
	(engine) => {
		let db: MigratedDatabase;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, releasedSchema);
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("adds provider_receipt_number and both indexes, numbers recorded STK callbacks from their payload, and leaves nothing for a second migrate", async () => {
			const at = new Date("2026-11-27T09:00:00.000Z");
			const record = async (eventType: string, payload: string) => {
				const id = randomUUID();
				await db.insert("provider_event_records", {
					id,
					provider: "DARAJA",
					provider_account_id: "174379",
					event_id: `evt-${id}`,
					event_type: eventType,
					raw_payload: payload,
					payload_hash: `hash-${id}`,
					status: "PROCESSED",
					created_at: at,
					updated_at: at,
				});
				return id;
			};
			const full = await record("stk.callback", fullCallback("RKT4ABC123"));
			const summary = await record(
				"stk.callback",
				JSON.stringify({
					checkout_request_id: "ws_CO_2",
					provider_receipt_number: "RKT4DEF456",
				}),
			);
			const failed = await record(
				"stk.callback",
				JSON.stringify({ checkout_request_id: "ws_CO_3" }),
			);
			const empty = await record("stk.callback", "{}");
			const paybill = await record(
				"c2b.confirmation",
				JSON.stringify({ TransID: "RKT4GHI789" }),
			);

			const runContext = {
				query: db.query,
				dialect: db.dialect,
				steps: [callbackReceiptLookupIndexes, callbackReceiptNumbers],
				schemaTables: new Set(["provider_event_records", "provider_callbacks"]),
				rerun: "npx @senly/cli migrate",
			};
			await runPendingSteps(runContext, "before_diff");
			await db.apply(await db.plan());
			expect(await runPendingSteps(runContext, "after_diff")).toEqual([
				callbackReceiptNumbers.id,
			]);

			const receiptOf = async (id: string) =>
				(await db.select("provider_event_records", { id }))[0]
					?.provider_receipt_number;
			expect({
				full: await receiptOf(full),
				summary: await receiptOf(summary),
				failed: await receiptOf(failed),
				empty: await receiptOf(empty),
				paybill: await receiptOf(paybill),
			}).toEqual({
				full: "RKT4ABC123",
				summary: "RKT4DEF456",
				failed: null,
				empty: null,
				paybill: null,
			});

			const built: Record<string, string[]> = {};
			for (const [index, { table }] of Object.entries(INDEXES)) {
				built[index] = (
					await db.query(
						db.dialect === "postgres"
							? `select a.attname as name from pg_index i join pg_class c on c.oid = i.indexrelid join lateral unnest(i.indkey) with ordinality as k(attnum, position) on true join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum where c.relname = '${index}' and i.indisvalid order by k.position`
							: `select column_name as name from information_schema.statistics where table_schema = database() and table_name = '${table}' and index_name = '${index}' order by seq_in_index`,
					)
				).rows.map((row) => String(row.name));
			}
			expect(built).toEqual(
				Object.fromEntries(
					Object.entries(INDEXES).map(([index, { columns }]) => [
						index,
						columns,
					]),
				),
			);
			expect(await pendingSteps(runContext)).toEqual([]);
			expect(
				(await db.plan()).statements.filter(
					(entry) => entry.kind !== "registry",
				),
			).toEqual([]);
		}, 300_000);
	},
);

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
import { paymentAttemptHintKeyIndex } from "../../src/migrations/steps/2026-11-30-05-payment-attempt-hint-key-index";
import { paymentAttemptHintKeys } from "../../src/migrations/steps/2026-11-30-06-payment-attempt-hint-keys";

const current = resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables;
const attempts = current.paymentAttemptSchema;
if (attempts === undefined || !("$ir" in attempts)) {
	throw new Error("No table builder named paymentAttemptSchema");
}
const ir: TableIR = attempts.$ir();
const { hintKey: _hintKey, ...releasedColumns } = ir.columns;
const releasedSchema = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: {
		...current,
		paymentAttemptSchema: {
			...ir,
			columns: releasedColumns,
			indexes: ir.indexes.filter(
				(entry) => entry.name !== "payment_attempt_hint_key_idx",
			),
		},
	},
	plugins: [],
});

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"the payment attempt hint key steps on %s",
	(engine) => {
		let db: MigratedDatabase;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, releasedSchema);
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("adds hint_key and its index, keys every reported transaction ID the way receipts look them up, and leaves nothing for a second migrate", async () => {
			const at = new Date("2026-11-27T09:00:00.000Z");
			const customerId = randomUUID();
			await db.insert("customers", {
				id: customerId,
				email: `hint-keys-${customerId}@example.com`,
				first_name: "Hint",
				created_at: at,
				updated_at: at,
			});
			const intentId = randomUUID();
			await db.insert("payment_intents", {
				id: intentId,
				customer_id: customerId,
				amount: 770,
				currency: "USD",
				status: "PROCESSING",
				created_at: at,
				updated_at: at,
			});
			const attempt = async (hint: string | null) => {
				const id = randomUUID();
				await db.insert("payment_attempts", {
					id,
					payment_intent_id: intentId,
					provider: "EVM",
					network: "base",
					account: "0x1111111111111111111111111111111111111111",
					flow: "PAYER_TRANSFER",
					status: "SUPERSEDED",
					hint_reference: hint,
					amount: 770,
					currency: "USD",
					asset_id: "USDC",
					asset_symbol: "USDC",
					asset_decimals: 6,
					asset_unit: "USD",
					asset_amount: "7700000",
					asset_offset: "0",
					asset_amount_received: "0",
					created_at: at,
					updated_at: at,
				});
				return id;
			};
			const suffixed = await attempt("  0xABCdef:log-3 ");
			const plain = await attempt("0xPlainHash");
			const leadingColon = await attempt(":0xColon");
			const blank = await attempt("   ");
			const none = await attempt(null);

			const runContext = {
				query: db.query,
				dialect: db.dialect,
				steps: [paymentAttemptHintKeyIndex, paymentAttemptHintKeys],
				schemaTables: new Set(["payment_attempts"]),
				rerun: "npx @senly/cli migrate",
			};
			expect(await runPendingSteps(runContext, "before_diff")).toEqual([
				paymentAttemptHintKeyIndex.id,
			]);
			await db.apply(await db.plan());
			expect(await runPendingSteps(runContext, "after_diff")).toEqual([
				paymentAttemptHintKeys.id,
			]);
			expect(await paymentAttemptHintKeys.isApplied(db.query, db.dialect)).toBe(
				true,
			);

			const keyOf = async (id: string) =>
				(await db.select("payment_attempts", { id }))[0]?.hint_key;
			expect({
				suffixed: await keyOf(suffixed),
				plain: await keyOf(plain),
				leadingColon: await keyOf(leadingColon),
				blank: await keyOf(blank),
				none: await keyOf(none),
			}).toEqual({
				suffixed: "0xabcdef",
				plain: "0xplainhash",
				leadingColon: ":0xcolon",
				blank: null,
				none: null,
			});

			const indexColumns = (
				await db.query(
					db.dialect === "postgres"
						? `select a.attname as name from pg_index i join pg_class c on c.oid = i.indexrelid join lateral unnest(i.indkey) with ordinality as k(attnum, position) on true join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum where c.relname = 'payment_attempt_hint_key_idx' and i.indisvalid order by k.position`
						: "select column_name as name from information_schema.statistics where table_schema = database() and table_name = 'payment_attempts' and index_name = 'payment_attempt_hint_key_idx' order by seq_in_index",
				)
			).rows.map((row) => String(row.name));
			expect(indexColumns).toEqual(["provider", "network", "hint_key"]);
			expect(await pendingSteps(runContext)).toEqual([]);
			expect(
				(await db.plan()).statements.filter(
					(entry) => entry.kind !== "registry",
				),
			).toEqual([]);
		}, 300_000);
	},
);

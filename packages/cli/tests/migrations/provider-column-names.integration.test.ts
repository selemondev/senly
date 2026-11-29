import { randomUUID } from "node:crypto";

import { column, defineTable } from "@senly/schema";
import type { ColumnIR, TableIR } from "@senly/schema/engine";
import { buildSchema } from "@senly/schema/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SENLY_TABLES_VERSION } from "@/core/db/schema";
import { resolveSenlyTablesAtVersion } from "@/core/schema-registry";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	refusalOf,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import { runPendingSteps } from "../../src/migrations/run-steps";
import { providerColumnNames } from "../../src/migrations/steps/2026-11-23-01-provider-column-names";

const before = defineTable("before", {
	paymentProvider: column.string("payment_provider", { length: 50 }).notNull(),
	resultCode: column.string("result_code", { length: 20 }),
	kind: column
		.enum(
			"kind",
			[
				"stk",
				"transaction_status",
				"transaction_status_timeout",
				"reversal",
				"b2c_result",
				"account_balance_result",
				"c2b_validation",
				"c2b_confirmation",
				"pull",
				"unknown",
			] as const,
			{ enumName: "provider_callback_kind" },
		)
		.default("unknown")
		.notNull(),
}).columns;

const withColumns = (
	builder: { $ir(): TableIR },
	replaced: Record<string, ColumnIR>,
): TableIR => {
	const table = builder.$ir();
	const renamed = <
		T extends { columns: TableIR["indexes"][number]["columns"] },
	>(
		entry: T,
	): T => ({
		...entry,
		columns: entry.columns.map((ref) => {
			const previous = replaced[ref.name];
			return previous === undefined ? ref : { ...ref, name: previous.name };
		}),
	});
	return {
		...table,
		columns: Object.fromEntries(
			Object.entries(table.columns).map(([key, column]) => [
				key,
				replaced[column.name] ?? column,
			]),
		),
		indexes: table.indexes.map(renamed),
		uniques: table.uniques.map(renamed),
	};
};

const current = resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables;

const builderOf = (key: string): { $ir(): TableIR } => {
	const table = current[key];
	if (table === undefined || !("$ir" in table)) {
		throw new Error(`No table builder named ${key}`);
	}
	return table;
};
const provider = { provider: before.paymentProvider };

const refundsBeforeRenames = withColumns(builderOf("refundSchema"), provider);
const refundsGuard = refundsBeforeRenames.mutationGuard;

const schemaBeforeRenames = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: {
		...current,
		paymentReceiptSchema: withColumns(
			builderOf("paymentReceiptSchema"),
			provider,
		),
		payoutSchema: withColumns(builderOf("payoutSchema"), provider),
		refundSchema: {
			...refundsBeforeRenames,
			mutationGuard:
				refundsGuard?.predicate.kind === "old_column_in"
					? {
							...refundsGuard,
							predicate: { ...refundsGuard.predicate, writable: undefined },
						}
					: refundsGuard,
		},
		transactionSchema: withColumns(builderOf("transactionSchema"), provider),
		providerCallbackSchema: withColumns(builderOf("providerCallbackSchema"), {
			provider_code: before.resultCode,
			kind: before.kind,
		}),
	},
	plugins: [],
});

const RENAMED = [
	["payment_receipts", "provider"],
	["payouts", "provider"],
	["refunds", "provider"],
	["transactions", "provider"],
	["provider_callbacks", "provider_code"],
] as const;

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"the provider column names step on %s",
	(engine) => {
		let db: MigratedDatabase;
		const dialect = engine === "postgres:16" ? "postgres" : "mysql";
		const statements = providerColumnNames.statements(dialect, null);
		const ids = {
			customer: randomUUID(),
			intent: randomUUID(),
			transaction: randomUUID(),
			receipt: randomUUID(),
			refund: randomUUID(),
			payout: randomUUID(),
			callback: randomUUID(),
		};
		const succeededAt = new Date("2026-11-20T09:00:00.000Z");

		const columnNames = async (table: string) =>
			(
				await db.query(
					`select column_name as name from information_schema.columns where table_schema = ${dialect === "postgres" ? "current_schema()" : "database()"} and table_name = '${table}'`,
				)
			).rows.map((row) => String(row.name));

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaBeforeRenames);
			await db.insert("customers", {
				id: ids.customer,
				first_name: "Amina",
				email: `${ids.customer}@example.com`,
			});
			await db.insert("payment_intents", {
				currency: "KES",
				id: ids.intent,
				customer_id: ids.customer,
				amount: 150_000,
			});
			await db.insert("transactions", {
				currency: "KES",
				id: ids.transaction,
				customer_id: ids.customer,
				payment_intent_id: ids.intent,
				amount: 150_000,
				status: "COMPLETED",
				payment_provider: "DARAJA",
				provider_reference: "SKL0000001",
			});
			await db.insert("payment_receipts", {
				currency: "KES",
				id: ids.receipt,
				payment_provider: "DARAJA",
				provider_transaction_id: "SKL0000001",
				payment_reference: "INV-1",
				amount: 150_000,
				provider_transaction_time: "20261120090000",
				payer_phone_number: "254708374149",
				raw: "{}",
				status: "SETTLED",
				status_changes: "[]",
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "150000",
				account: "600000",
				occurred_at: succeededAt,
			});
			await db.insert("refunds", {
				currency: "KES",
				id: ids.refund,
				payment_intent_id: ids.intent,
				customer_id: ids.customer,
				amount: 50_000,
				status: "SUCCEEDED",
				succeeded_at: succeededAt,
				payment_provider: "DARAJA",
			});
			await db.insert("payouts", {
				currency: "KES",
				id: ids.payout,
				customer_id: ids.customer,
				amount: 20_000,
				status: "SUCCEEDED",
				succeeded_at: succeededAt,
				recipient_identifier: "254708374149",
				originator_conversation_id: randomUUID(),
				payment_provider: "DARAJA",
			});
			await db.insert("provider_callbacks", {
				currency: "KES",
				id: ids.callback,
				provider: "DARAJA",
				route: "/providers/daraja/stk/callback",
				kind: "stk",
				headers: "{}",
				result_code: "0",
			});
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("renames the columns, keeps every value, and finishes on a re-run after a kill", async () => {
			expect(await providerColumnNames.isApplied(db.query, dialect)).toBe(
				false,
			);
			for (const statement of statements.slice(0, 2)) {
				await db.query(statement.sql);
				expect(await statement.done?.(db.query), statement.sql).toBe(true);
			}

			expect(
				await runPendingSteps(
					{
						query: db.query,
						dialect,
						steps: [providerColumnNames],
						schemaTables: new Set(RENAMED.map(([table]) => table)),
						rerun: "npx @senly/cli migrate",
					},
					"before_diff",
				),
			).toEqual([providerColumnNames.id]);
			expect(await providerColumnNames.isApplied(db.query, dialect)).toBe(true);

			for (const [table, renamed] of RENAMED) {
				const names = await columnNames(table);
				expect(names, table).toContain(renamed);
				expect(names, table).not.toContain("payment_provider");
				expect(names, table).not.toContain("result_code");
			}
			const providers = await Promise.all(
				(
					[
						["transactions", ids.transaction],
						["payment_receipts", ids.receipt],
						["refunds", ids.refund],
						["payouts", ids.payout],
					] as const
				).map(async ([table, id]) => {
					const [row] = await db.select(table, { id });
					return row?.provider;
				}),
			);
			expect(providers).toEqual(["DARAJA", "DARAJA", "DARAJA", "DARAJA"]);
			const [callback] = await db.select("provider_callbacks", {
				id: ids.callback,
			});
			expect({
				kind: callback?.kind,
				provider_code: callback?.provider_code,
			}).toEqual({ kind: "stk", provider_code: "0" });
		}, 300_000);

		it("leaves the schema diff only the later refund freeze rule to plan", async () => {
			expect(
				(await db.plan()).statements.filter(
					(entry) =>
						entry.kind !== "registry" &&
						!(
							entry.table === "refunds" &&
							/senly_guard_refunds|senly_truncate_/.test(entry.sql)
						),
				),
			).toEqual([]);
		}, 120_000);

		it("stores a callback kind outside the old list and keeps its unknown default", async () => {
			const id = randomUUID();
			await db.insert("provider_callbacks", {
				currency: "KES",
				id,
				provider: "DARAJA",
				route: "/providers/daraja/pull",
				kind: "charge_settled",
				headers: "{}",
			});
			const defaulted = randomUUID();
			await db.insert("provider_callbacks", {
				currency: "KES",
				id: defaulted,
				provider: "DARAJA",
				route: "/providers/daraja/pull",
				headers: "{}",
			});
			const [stored] = await db.select("provider_callbacks", { id });
			const [fallback] = await db.select("provider_callbacks", {
				id: defaulted,
			});
			expect([stored?.kind, fallback?.kind]).toEqual([
				"charge_settled",
				"unknown",
			]);
		});

		it("still refuses UPDATE on a succeeded refund and a succeeded payout", async () => {
			expect(
				(
					await refusalOf(
						db.update("refunds", { amount: 1 }, { id: ids.refund }),
					)
				).kind,
			).toBe("guard");
			expect(
				(
					await refusalOf(
						db.update("payouts", { provider: "OTHER" }, { id: ids.payout }),
					)
				).kind,
			).toBe("guard");
		});
	},
);

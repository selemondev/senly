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
import { providerTypeRetype } from "../../src/migrations/steps/2026-11-22-03-provider-type-retype";
import { providerColumnNames } from "../../src/migrations/steps/2026-11-23-01-provider-column-names";

const released = defineTable("before", {
	provider: column
		.enum("provider", ["DARAJA"] as const, { enumName: "provider_type" })
		.default("DARAJA")
		.notNull(),
	paymentProvider: column
		.enum("payment_provider", ["DARAJA"] as const, {
			enumName: "provider_type",
		})
		.default("DARAJA")
		.notNull(),
	allowedProviders: column
		.json("allowed_providers")
		.default(["DARAJA"])
		.notNull(),
}).columns;

const current = resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables;

const ENUM_COLUMNS = [
	["agentOrderSchema", "agent_orders", "provider", released.provider],
	["agentQuoteSchema", "agent_quotes", "provider", released.provider],
	[
		"paymentIntentSchema",
		"payment_intents",
		"payment_provider",
		released.paymentProvider,
	],
	[
		"paymentMethodSchema",
		"payment_methods",
		"payment_provider",
		released.paymentProvider,
	],
	[
		"paymentReceiptSchema",
		"payment_receipts",
		"provider",
		released.paymentProvider,
	],
	["payoutSchema", "payouts", "provider", released.paymentProvider],
	[
		"providerCallbackSchema",
		"provider_callbacks",
		"provider",
		released.provider,
	],
	["refundSchema", "refunds", "provider", released.paymentProvider],
	["transactionSchema", "transactions", "provider", released.paymentProvider],
] as const;

const withColumn = (
	key: string,
	name: string,
	replacement: ColumnIR,
): TableIR => {
	const builder = current[key];
	if (builder === undefined || !("$ir" in builder)) {
		throw new Error(`No table builder named ${key}`);
	}
	const table: TableIR = builder.$ir();
	const renamed = <
		T extends { columns: TableIR["indexes"][number]["columns"] },
	>(
		entry: T,
	): T => ({
		...entry,
		columns: entry.columns.map((ref) =>
			ref.name === name ? { ...ref, name: replacement.name } : ref,
		),
	});
	return {
		...table,
		columns: Object.fromEntries(
			Object.entries(table.columns).map(([field, entry]) => [
				field,
				entry.name === name ? replacement : entry,
			]),
		),
		indexes: table.indexes.map(renamed),
		uniques: table.uniques.map(renamed),
	};
};

const releasedSchema = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: {
		...current,
		...Object.fromEntries(
			ENUM_COLUMNS.map(([key, , name, column]) => [
				key,
				withColumn(key, name, column),
			]),
		),
		agentAuthorizationPolicySchema: withColumn(
			"agentAuthorizationPolicySchema",
			"allowed_providers",
			released.allowedProviders,
		),
	},
	plugins: [],
});

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"the provider type retype step on %s",
	(engine) => {
		let db: MigratedDatabase;
		const dialect = engine === "postgres:16" ? "postgres" : "mysql";
		const schemaOf = dialect === "postgres" ? "current_schema()" : "database()";
		const ids = {
			customer: randomUUID(),
			method: randomUUID(),
			intent: randomUUID(),
			transaction: randomUUID(),
			receipt: randomUUID(),
			refund: randomUUID(),
			payout: randomUUID(),
			callback: randomUUID(),
			identity: randomUUID(),
			policy: randomUUID(),
			quote: randomUUID(),
			order: randomUUID(),
		};
		const succeededAt = new Date("2026-11-20T09:00:00.000Z");
		const expiresAt = new Date("2026-11-27T09:00:00.000Z");

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, releasedSchema);
			await db.insert("customers", {
				id: ids.customer,
				first_name: "Amina",
				email: `${ids.customer}@example.com`,
			});
			await db.insert("payment_methods", {
				id: ids.method,
				customer_id: ids.customer,
				payer_type: "phone",
				payer_identifier: "254708374149",
			});
			await db.insert("payment_intents", {
				currency: "KES",
				id: ids.intent,
				customer_id: ids.customer,
				amount: 150_000,
				phone_number: "254708374149",
			});
			await db.insert("transactions", {
				currency: "KES",
				id: ids.transaction,
				customer_id: ids.customer,
				payment_intent_id: ids.intent,
				amount: 150_000,
				status: "COMPLETED",
				provider_reference: "SKL0000001",
			});
			await db.insert("payment_receipts", {
				currency: "KES",
				id: ids.receipt,
				provider_transaction_id: "SKL0000001",
				payment_reference: "INV-1",
				amount: 150_000,
				provider_transaction_time: "20261120090000",
				provider_recorded_at: succeededAt,
				receiver_account_id: "600000",
				payer_phone_number: "254708374149",
				raw_payload: "{}",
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
			});
			await db.insert("provider_callbacks", {
				currency: "KES",
				id: ids.callback,
				route: "/providers/daraja/stk/callback",
				kind: "stk",
				headers: "{}",
			});
			await db.insert("agent_identities", {
				id: ids.identity,
				name: "Procurement agent",
			});
			await db.insert("agent_authorization_policies", {
				id: ids.policy,
				agent_identity_id: ids.identity,
				name: "Up to KES 1,500",
				max_amount: 150_000,
			});
			await db.insert("agent_quotes", {
				currency: "KES",
				id: ids.quote,
				agent_identity_id: ids.identity,
				authorization_policy_id: ids.policy,
				customer_id: ids.customer,
				total_amount: 150_000,
				line_items: "[]",
				expires_at: expiresAt,
			});
			await db.insert("agent_orders", {
				currency: "KES",
				id: ids.order,
				quote_id: ids.quote,
				agent_identity_id: ids.identity,
				authorization_policy_id: ids.policy,
				customer_id: ids.customer,
				status: "COMPLETED",
				total_amount: 150_000,
				approval_expires_at: expiresAt,
				line_items: "[]",
			});
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("retypes every provider column, keeps DARAJA, drops the defaults and finishes on a re-run after a kill", async () => {
			const statements = providerTypeRetype.statements(dialect, null);
			expect(await providerTypeRetype.isApplied(db.query, dialect)).toBe(false);
			for (const statement of statements.slice(0, 2)) {
				await db.query(statement.sql);
				expect(await statement.done?.(db.query), statement.sql).toBe(true);
			}

			expect(
				await runPendingSteps(
					{
						query: db.query,
						dialect,
						steps: [providerTypeRetype, providerColumnNames],
						schemaTables: new Set(ENUM_COLUMNS.map(([, table]) => table)),
						rerun: "npx @senly/cli migrate",
					},
					"before_diff",
				),
			).toEqual([providerTypeRetype.id, providerColumnNames.id]);
			expect(await providerTypeRetype.isApplied(db.query, dialect)).toBe(true);
			await db.apply(await db.plan());

			const columns = (
				await db.query(
					`select table_name as name, column_name as col, column_default as fallback, data_type as type from information_schema.columns where table_schema = ${schemaOf} and column_name in ('provider', 'payment_provider', 'allowed_providers')`,
				)
			).rows.map((row) => ({
				table: String(row.name),
				column: String(row.col),
				fallback: row.fallback ?? null,
				type: String(row.type),
			}));
			for (const [, table, name] of ENUM_COLUMNS) {
				expect(
					columns.find(
						(entry) => entry.table === table && entry.column === name,
					),
					`${table}.${name}`,
				).toMatchObject({
					fallback: null,
					type: dialect === "postgres" ? "character varying" : "varchar",
				});
			}
			expect(
				columns.find((entry) => entry.table === "agent_authorization_policies"),
			).toMatchObject({ fallback: null });
			if (dialect === "postgres") {
				expect(
					Number(
						(
							await db.query(
								"select count(*) as total from pg_type where typname = 'provider_type' and typnamespace = to_regnamespace(current_schema())::oid",
							)
						).rows[0]?.total,
					),
				).toBe(0);
			}

			const stored = await Promise.all(
				(
					[
						["agent_orders", ids.order, "provider"],
						["agent_quotes", ids.quote, "provider"],
						["payment_intents", ids.intent, "payment_provider"],
						["payment_methods", ids.method, "payment_provider"],
						["payment_receipts", ids.receipt, "provider"],
						["payouts", ids.payout, "provider"],
						["provider_callbacks", ids.callback, "provider"],
						["refunds", ids.refund, "provider"],
						["transactions", ids.transaction, "provider"],
					] as const
				).map(async ([table, id, name]) => {
					const [row] = await db.select(table, { id });
					return row?.[name];
				}),
			);
			expect(stored).toEqual(Array.from({ length: 9 }, () => "DARAJA"));
			const [policy] = await db.select("agent_authorization_policies", {
				id: ids.policy,
			});
			expect(policy?.allowed_providers).toEqual(["DARAJA"]);
		}, 300_000);

		it("leaves nothing for a second migrate to plan", async () => {
			expect(await providerTypeRetype.isApplied(db.query, dialect)).toBe(true);
			expect(
				(await db.plan()).statements.filter(
					(entry) => entry.kind !== "registry",
				),
			).toEqual([]);
		}, 120_000);

		it("still refuses UPDATE on a succeeded refund, a succeeded payout and a completed agent order", async () => {
			const refusals = await Promise.all([
				refusalOf(db.update("refunds", { amount: 1 }, { id: ids.refund })),
				refusalOf(
					db.update("payouts", { provider: "OTHER" }, { id: ids.payout }),
				),
				refusalOf(
					db.update("agent_orders", { provider: "OTHER" }, { id: ids.order }),
				),
			]);
			expect(refusals.map((refusal) => refusal.kind)).toEqual([
				"guard",
				"guard",
				"guard",
			]);
		});
	},
);

describe.skipIf(integrationUnavailableReason() !== null)(
	"the provider type retype step on postgres:16 after the column renames already ran",
	() => {
		let db: MigratedDatabase;
		const ids = {
			customer: randomUUID(),
			intent: randomUUID(),
			transaction: randomUUID(),
		};

		beforeAll(async () => {
			db = await startMigratedDatabase("postgres:16", releasedSchema);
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
				phone_number: "254708374149",
			});
			await db.insert("transactions", {
				currency: "KES",
				id: ids.transaction,
				customer_id: ids.customer,
				payment_intent_id: ids.intent,
				amount: 150_000,
				status: "COMPLETED",
				provider_reference: "SKL0000001",
			});
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("converts the renamed enum columns, keeps DARAJA and leaves nothing for the diff", async () => {
			const run = (steps: Parameters<typeof runPendingSteps>[0]["steps"]) =>
				runPendingSteps(
					{
						query: db.query,
						dialect: "postgres",
						steps,
						schemaTables: new Set(ENUM_COLUMNS.map(([, table]) => table)),
						rerun: "npx @senly/cli migrate",
					},
					"before_diff",
				);
			expect(await run([providerColumnNames])).toEqual([
				providerColumnNames.id,
			]);
			expect(await run([providerTypeRetype])).toEqual([providerTypeRetype.id]);
			expect(await providerTypeRetype.isApplied(db.query, "postgres")).toBe(
				true,
			);
			await db.apply(await db.plan());

			const columns = (
				await db.query(
					"select table_name as name, column_default as fallback, data_type as type from information_schema.columns where table_schema = current_schema() and column_name = 'provider' and table_name in ('payment_receipts', 'payouts', 'refunds', 'transactions') order by table_name",
				)
			).rows.map((row) => ({
				table: String(row.name),
				fallback: row.fallback ?? null,
				type: String(row.type),
			}));
			expect(columns).toEqual(
				["payment_receipts", "payouts", "refunds", "transactions"].map(
					(table) => ({ table, fallback: null, type: "character varying" }),
				),
			);
			const [transaction] = await db.select("transactions", {
				id: ids.transaction,
			});
			expect(transaction?.provider).toBe("DARAJA");
			expect(
				(await db.plan()).statements.filter(
					(entry) => entry.kind !== "registry",
				),
			).toEqual([]);
		}, 300_000);
	},
);

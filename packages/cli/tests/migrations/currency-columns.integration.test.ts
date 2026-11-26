import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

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
import { currencyColumns } from "../../src/migrations/steps/2026-11-24-07-currency-columns";

const RETYPED = [
	"agent_orders",
	"agent_quotes",
	"credit_notes",
	"customer_balance_transactions",
	"discount_redemptions",
	"invoice_line_items",
	"invoices",
	"ledger_entries",
	"payment_intents",
	"payment_receipts",
	"payouts",
	"price_tiers",
	"prices",
	"refunds",
	"transactions",
];

const ADDED = [
	"subscriptions",
	"checkout_sessions",
	"payment_links",
	"revenue_recognition_slices",
	"provider_callbacks",
];

const WIDENED = new Map(
	Object.entries({
		agent_authorization_policies: ["max_amount"],
		agent_orders: ["total_amount"],
		agent_quotes: ["total_amount"],
		credit_notes: ["amount", "tax"],
		customer_balance_transactions: ["amount"],
		discounts: ["value", "minimum_amount", "maximum_discount_amount"],
		payment_intents: ["amount"],
		payment_receipts: ["amount"],
		payouts: ["amount", "fee"],
		price_tiers: ["unit_amount", "flat_amount"],
		prices: ["unit_amount", "billing_threshold_amount_gte"],
		provider_callbacks: ["amount"],
		refunds: ["amount"],
		subscriptions: ["billing_threshold_amount_gte"],
		transactions: ["amount"],
	}),
);

const LEDGER_ROWS = 100_000;

const releasedCurrency: ColumnIR = defineTable("before", {
	currency: column
		.enum("currency", ["KES"] as const, { enumName: "currency_type" })
		.default("KES")
		.notNull(),
}).columns.currency;

const current = resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables;

const integerLiterals = <Node>(node: Node): Node =>
	JSON.parse(
		JSON.stringify(node, (_key, value) =>
			value?.constructor === BigInt ? Number(value) : value,
		),
	);

const released = (table: TableIR): TableIR => {
	const widened = WIDENED.get(table.name) ?? [];
	const columns = Object.entries(table.columns).flatMap(
		([field, entry]): [string, ColumnIR][] => {
			if (entry.name === "currency") {
				if (ADDED.includes(table.name)) return [];
				if (RETYPED.includes(table.name)) return [[field, releasedCurrency]];
			}
			return [
				[
					field,
					widened.includes(entry.name)
						? integerLiterals({ ...entry, type: "integer" })
						: entry,
				],
			];
		},
	);
	return {
		...table,
		columns: Object.fromEntries(columns),
		checks: table.checks
			.filter(({ name }) => name !== `${table.name}_currency_check`)
			.map((check) => (widened.length > 0 ? integerLiterals(check) : check)),
	};
};

const releasedSchema = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: Object.fromEntries(
		Object.entries(current).map(([key, builder]) => [
			key,
			"$ir" in builder ? released(builder.$ir()) : builder,
		]),
	),
	plugins: [],
});

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"the currency columns step on %s",
	(engine) => {
		let db: MigratedDatabase;
		const dialect = engine === "postgres:16" ? "postgres" : "mysql";
		const schemaOf = dialect === "postgres" ? "current_schema()" : "database()";
		const ids = {
			customer: randomUUID(),
			product: randomUUID(),
			price: randomUUID(),
			subscription: randomUUID(),
			invoice: randomUUID(),
			creditNote: randomUUID(),
			discount: randomUUID(),
			redemption: randomUUID(),
			balance: randomUUID(),
			ledger: randomUUID(),
			intent: randomUUID(),
			transaction: randomUUID(),
			receipt: randomUUID(),
			refund: randomUUID(),
			payout: randomUUID(),
			identity: randomUUID(),
			policy: randomUUID(),
			quote: randomUUID(),
			order: randomUUID(),
			link: randomUUID(),
			session: randomUUID(),
			slice: randomUUID(),
			callback: randomUUID(),
			largeReceipt: randomUUID(),
		};
		const at = new Date("2026-11-20T09:00:00.000Z");
		const later = new Date("2026-12-20T09:00:00.000Z");

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, releasedSchema);
			const rows: Parameters<MigratedDatabase["insert"]>[] = [
				[
					"customers",
					{
						id: ids.customer,
						first_name: "Amina",
						email: `${ids.customer}@example.com`,
					},
				],
				["products", { id: ids.product, name: "Pro", normalized_name: "pro" }],
				[
					"prices",
					{ id: ids.price, product_id: ids.product, unit_amount: 150_000 },
				],
				["price_tiers", { price_id: ids.price, unit_amount: 150_000 }],
				[
					"subscriptions",
					{
						id: ids.subscription,
						customer_id: ids.customer,
						current_period_start: at,
						current_period_end: later,
					},
				],
				["invoices", { id: ids.invoice, customer_id: ids.customer }],
				[
					"invoice_line_items",
					{
						invoice_id: ids.invoice,
						description: "Pro plan",
						quantity: 1,
						unit_amount: 150_000,
						amount: 150_000,
					},
				],
				[
					"credit_notes",
					{
						id: ids.creditNote,
						number: "CN-0001",
						invoice_id: ids.invoice,
						customer_id: ids.customer,
						outcome: "REDUCE_AMOUNT_DUE",
						amount: 10_000,
					},
				],
				[
					"discounts",
					{
						id: ids.discount,
						code: "LAUNCH",
						normalized_code: "launch",
						value: 10,
						amount_off: 10,
						currency: "KES",
						minimum_amount: 0,
						maximum_discount_amount: 50_000,
					},
				],
				[
					"discount_redemptions",
					{
						id: ids.redemption,
						discount_id: ids.discount,
						customer_id: ids.customer,
						discount_amount: 15_000,
					},
				],
				[
					"customer_balance_transactions",
					{
						id: ids.balance,
						customer_id: ids.customer,
						amount: 5_000,
						ending_balance: 5_000,
						type: "ADJUSTMENT",
					},
				],
				[
					"ledger_entries",
					{
						id: ids.ledger,
						entry_group_id: randomUUID(),
						account: "REVENUE",
						direction: "CREDIT",
						amount: 150_000,
						source_type: "invoice",
						source_id: ids.invoice,
					},
				],
				[
					"payment_intents",
					{
						id: ids.intent,
						customer_id: ids.customer,
						amount: 150_000,
						phone_number: "254708374149",
						payment_provider: "DARAJA",
						status: "SUCCEEDED",
						amount_received: 150_000,
						completed_at: at,
					},
				],
				[
					"transactions",
					{
						id: ids.transaction,
						customer_id: ids.customer,
						payment_intent_id: ids.intent,
						amount: 150_000,
						provider: "DARAJA",
						status: "COMPLETED",
						provider_reference: "SKL0000001",
					},
				],
				[
					"payment_receipts",
					{
						id: ids.receipt,
						provider: "DARAJA",
						provider_transaction_id: "SKL0000001",
						payment_reference: "INV-1",
						amount: 150_000,
						provider_transaction_time: "20261120090000",
						provider_recorded_at: at,
						receiver_account_id: "600000",
						payer_phone_number: "254708374149",
						raw_payload: "{}",
						status: "SETTLED",
						status_changes: "[]",
						network: "mpesa",
						asset_id: "KES",
						asset_amount: "150000",
						account: "600000",
						occurred_at: at,
					},
				],
				[
					"refunds",
					{
						id: ids.refund,
						payment_intent_id: ids.intent,
						customer_id: ids.customer,
						amount: 50_000,
						provider: "DARAJA",
						status: "SUCCEEDED",
						succeeded_at: at,
					},
				],
				[
					"payouts",
					{
						id: ids.payout,
						customer_id: ids.customer,
						amount: 20_000,
						provider: "DARAJA",
						status: "SUCCEEDED",
						succeeded_at: at,
						recipient_identifier: "254708374149",
						originator_conversation_id: randomUUID(),
					},
				],
				["agent_identities", { id: ids.identity, name: "Procurement agent" }],
				[
					"agent_authorization_policies",
					{
						id: ids.policy,
						agent_identity_id: ids.identity,
						name: "Up to KES 1,500",
						max_amount: 150_000,
						allowed_providers: JSON.stringify(["DARAJA"]),
					},
				],
				[
					"agent_quotes",
					{
						id: ids.quote,
						agent_identity_id: ids.identity,
						authorization_policy_id: ids.policy,
						customer_id: ids.customer,
						provider: "DARAJA",
						total_amount: 150_000,
						line_items: "[]",
						expires_at: later,
					},
				],
				[
					"agent_orders",
					{
						id: ids.order,
						quote_id: ids.quote,
						agent_identity_id: ids.identity,
						authorization_policy_id: ids.policy,
						customer_id: ids.customer,
						provider: "DARAJA",
						status: "COMPLETED",
						total_amount: 150_000,
						approval_expires_at: later,
						line_items: "[]",
					},
				],
				[
					"payment_links",
					{
						id: ids.link,
						public_token: randomUUID(),
						mode: "PAYMENT",
						line_items: "[]",
						success_url: "https://acme.test/thanks",
						cancel_url: "https://acme.test/pricing",
						checkout_base_url: "https://acme.test/checkout",
						url: "https://acme.test/pay/pro",
					},
				],
				[
					"checkout_sessions",
					{
						id: ids.session,
						customer_id: ids.customer,
						customer_email: `${ids.customer}@example.com`,
						expires_at: later,
					},
				],
				[
					"revenue_recognition_slices",
					{
						id: ids.slice,
						invoice_id: ids.invoice,
						recognize_at: later,
						amount: 150_000,
					},
				],
				[
					"provider_callbacks",
					{
						id: ids.callback,
						provider: "DARAJA",
						route: "/providers/daraja/callback",
						kind: "stk",
						headers: "{}",
					},
				],
			];
			for (const [table, row] of rows) await db.insert(table, row);
			if (dialect === "postgres") {
				await db.query(
					`insert into ledger_entries (id, entry_group_id, account, direction, amount, source_type, source_id) select gen_random_uuid(), gen_random_uuid(), 'REVENUE', 'CREDIT', 1000, 'invoice', 'inv_' || n from generate_series(1, ${LEDGER_ROWS}) as n`,
				);
			}
		}, 600_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("survives a kill after each statement, keeps KES and leaves no currency default", async () => {
			const statements = currencyColumns.statements(dialect, null);
			expect(await currencyColumns.isApplied(db.query, dialect)).toBe(false);
			for (const [index, statement] of statements.slice(0, -1).entries()) {
				const started = performance.now();
				await db.query(statement.sql);
				if (
					dialect === "postgres" &&
					statement.sql.startsWith('alter table "ledger_entries"')
				) {
					console.info(
						`ledger_entries currency retype held its lock for ${Math.round(performance.now() - started)} ms over ${LEDGER_ROWS + 1} rows on ${engine}`,
					);
				}
				const done = await Promise.all(
					statements.map((entry) => entry.done?.(db.query)),
				);
				expect(done, statement.sql).toEqual(
					statements.map((_, position) => position <= index),
				);
			}

			expect(
				await runPendingSteps(
					{
						query: db.query,
						dialect,
						steps: [currencyColumns],
						schemaTables: new Set([...RETYPED, ...ADDED]),
						rerun: "npx @senly/cli migrate",
					},
					"before_diff",
				),
			).toEqual([currencyColumns.id]);
			expect(await currencyColumns.isApplied(db.query, dialect)).toBe(true);
			await db.apply(await db.plan());

			const currencyColumnsFound = (
				await db.query(
					`select table_name as name, column_default as fallback, data_type as type from information_schema.columns where table_schema = ${schemaOf} and column_name = 'currency'`,
				)
			).rows.map((row) => ({
				table: String(row.name),
				fallback: row.fallback ?? null,
				type: String(row.type),
			}));
			for (const table of [...RETYPED, ...ADDED]) {
				expect(
					currencyColumnsFound.find((entry) => entry.table === table),
					table,
				).toEqual({
					table,
					fallback: null,
					type: dialect === "postgres" ? "character varying" : "varchar",
				});
			}
			expect(
				currencyColumnsFound.filter((entry) => entry.fallback !== null),
			).toEqual([]);
			if (dialect === "postgres") {
				expect(
					Number(
						(
							await db.query(
								"select count(*) as total from pg_type where typname = 'currency_type' and typnamespace = to_regnamespace(current_schema())::oid",
							)
						).rows[0]?.total,
					),
				).toBe(0);
			}

			const fixtures: [string, Parameters<MigratedDatabase["select"]>[1]][] = [
				["agent_orders", { id: ids.order }],
				["agent_quotes", { id: ids.quote }],
				["credit_notes", { id: ids.creditNote }],
				["customer_balance_transactions", { id: ids.balance }],
				["discount_redemptions", { id: ids.redemption }],
				["invoice_line_items", { invoice_id: ids.invoice }],
				["invoices", { id: ids.invoice }],
				["ledger_entries", { id: ids.ledger }],
				["payment_intents", { id: ids.intent }],
				["payment_receipts", { id: ids.receipt }],
				["payouts", { id: ids.payout }],
				["price_tiers", { price_id: ids.price }],
				["prices", { id: ids.price }],
				["refunds", { id: ids.refund }],
				["transactions", { id: ids.transaction }],
				["subscriptions", { id: ids.subscription }],
				["checkout_sessions", { id: ids.session }],
				["payment_links", { id: ids.link }],
				["revenue_recognition_slices", { id: ids.slice }],
				["provider_callbacks", { id: ids.callback }],
			];
			const stored = await Promise.all(
				fixtures.map(async ([table, where]) => {
					const [row] = await db.select(table, where);
					return [table, row?.currency];
				}),
			);
			expect(stored).toEqual(fixtures.map(([table]) => [table, "KES"]));

			const widened = (
				await db.query(
					`select table_name as name, column_name as col, data_type as type from information_schema.columns where table_schema = ${schemaOf} and data_type in ('integer', 'int', 'bigint')`,
				)
			).rows.map(
				(row) => `${String(row.name)}.${String(row.col)}:${String(row.type)}`,
			);
			for (const [table, names] of WIDENED) {
				for (const name of names) {
					expect(widened).toContain(`${table}.${name}:bigint`);
				}
			}
		}, 600_000);

		it("declares no currency default in any table definition", () => {
			const defaults = Object.values(current).flatMap((builder) => {
				if (!("$ir" in builder)) return [];
				const table = builder.$ir();
				return Object.values(table.columns)
					.filter(
						(entry) => entry.name === "currency" && entry.default !== undefined,
					)
					.map(() => table.name);
			});
			expect(defaults).toEqual([]);
		});

		it("leaves nothing for a second migrate to plan", async () => {
			expect(await currencyColumns.isApplied(db.query, dialect)).toBe(true);
			expect(
				await runPendingSteps(
					{
						query: db.query,
						dialect,
						steps: [currencyColumns],
						schemaTables: new Set([...RETYPED, ...ADDED]),
						rerun: "npx @senly/cli migrate",
					},
					"before_diff",
				),
			).toEqual([]);
			expect(
				(await db.plan()).statements.filter(
					(entry) => entry.kind !== "registry",
				),
			).toEqual([]);
		}, 120_000);

		it("writes and reads back a payment receipt of 3,000,000,000 minor units", async () => {
			await db.insert("payment_receipts", {
				id: ids.largeReceipt,
				provider: "DARAJA",
				provider_transaction_id: "SKL3000000",
				payment_reference: "INV-3",
				amount: 3_000_000_000,
				currency: "KES",
				provider_transaction_time: "20261120090000",
				provider_recorded_at: at,
				receiver_account_id: "600000",
				payer_phone_number: "254708374149",
				raw_payload: "{}",
				status: "SETTLED",
				status_changes: "[]",
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "3000000000",
				account: "600000",
				occurred_at: at,
			});
			const read = await db.internal.findPaymentReceiptByProviderTransactionId(
				"DARAJA",
				"SKL3000000",
			);
			expect(read).toMatchObject({ amount: 3_000_000_000, currency: "KES" });
		});

		it("still refuses UPDATE through the guard and freeze triggers", async () => {
			const refusals = await Promise.all([
				refusalOf(
					db.update("ledger_entries", { amount: 1 }, { id: ids.ledger }),
				),
				refusalOf(
					db.update(
						"customer_balance_transactions",
						{ amount: 1 },
						{ id: ids.balance },
					),
				),
				refusalOf(db.update("refunds", { amount: 1 }, { id: ids.refund })),
				refusalOf(db.update("payouts", { amount: 1 }, { id: ids.payout })),
				refusalOf(
					db.update("payment_intents", { amount: 1 }, { id: ids.intent }),
				),
				refusalOf(
					db.update("agent_orders", { total_amount: 1 }, { id: ids.order }),
				),
			]);
			expect(refusals.map((refusal) => refusal.kind)).toEqual(
				Array.from({ length: 6 }, () => "guard"),
			);
		});
	},
);

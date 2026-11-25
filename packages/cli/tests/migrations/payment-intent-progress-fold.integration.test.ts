import { randomUUID } from "node:crypto";

import {
	and,
	check,
	column,
	defineTable,
	foreignKey,
	freezeWhen,
	index,
	nonNegative,
	positive,
	requiredWhen,
	unique,
} from "@senly/schema";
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

import { runPendingSteps } from "../../src/migrations/run-steps";
import { paymentIntentProgressFold } from "../../src/migrations/steps/2026-11-22-02-payment-intent-progress-fold";

const paymentIntentsBeforeFold = defineTable(
	"payment_intents",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		customerId: column.uuid("customer_id").notNull(),
		amount: column.bigint("amount").notNull(),
		currency: column.string("currency", { length: 3 }).notNull(),
		phoneNumber: column.string("phone_number", { length: 20 }).notNull(),
		paymentProvider: column
			.string("payment_provider", { length: 50 })
			.notNull(),
		status: column
			.enum(
				"status",
				[
					"REQUIRES_CONFIRMATION",
					"PROCESSING",
					"REQUIRES_ACTION",
					"SUCCEEDED",
					"FAILED",
					"CANCELED",
				] as const,
				{ enumName: "payment_intent_status" },
			)
			.default("REQUIRES_CONFIRMATION")
			.notNull(),
		subscriptionId: column.uuid("subscription_id"),
		invoiceId: column.uuid("invoice_id"),
		providerTransactionId: column.string("provider_transaction_id", {
			length: 255,
		}),
		providerMetadata: column.json("provider_metadata"),
		idempotencyKey: column.string("idempotency_key", { length: 255 }),
		description: column.text("description"),
		lastError: column.json("last_error"),
		metadata: column.json("metadata"),
		completedAt: column.timestamptz("completed_at"),
		canceledAt: column.timestamptz("canceled_at"),
		testClockId: column.uuid("test_clock_id"),
		dunningAttempt: column.integer("dunning_attempt"),
		statusCheckedAt: column.timestamptz("status_checked_at"),
		reconciliationRequiredAt: column.timestamptz("reconciliation_required_at"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		paymentIntentsCurrencyCheck: check(
			"payment_intents_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
		paymentIntentCustomerIdxIndex: index("payment_intent_customer_idx").on(
			table.customerId,
		),
		paymentIntentStatusIdxIndex: index("payment_intent_status_idx").on(
			table.status,
			table.createdAt,
		),
		paymentIntentInvoiceIdxIndex: index("payment_intent_invoice_idx").on(
			table.invoiceId,
		),
		paymentIntentSubscriptionIdxIndex: index(
			"payment_intent_subscription_idx",
		).on(table.subscriptionId),
		paymentIntentCustomerStatusIdxIndex: index(
			"payment_intent_customer_status_idx",
		).on(table.customerId, table.status),
		paymentIntentIdempotencyKeyIdxUnique: unique(
			"payment_intent_idempotency_key_idx",
		)
			.on(table.idempotencyKey)
			.when(table.idempotencyKey.isNotNull()),
		paymentIntentProviderTransactionIdxUnique: unique(
			"payment_intent_provider_transaction_idx",
		)
			.on(table.providerTransactionId)
			.when(table.providerTransactionId.isNotNull()),
		paymentIntentOpenInvoiceIdxUnique: unique("payment_intent_open_invoice_idx")
			.on(table.invoiceId)
			.when(
				and(
					table.invoiceId.isNotNull(),
					table.status.in([
						"REQUIRES_CONFIRMATION",
						"PROCESSING",
						"REQUIRES_ACTION",
					]),
				),
			),
		paymentIntentAmountCheck: positive(
			"payment_intent_amount_check",
			table.amount,
		),
		paymentIntentDunningAttemptCheck: positive(
			"payment_intent_dunning_attempt_check",
			table.dunningAttempt,
		),
		paymentIntentCompletedAtCheck: requiredWhen(
			"payment_intent_completed_at_check",
			{ when: table.status.eq("SUCCEEDED"), require: table.completedAt },
		),
		paymentIntentCanceledAtCheck: requiredWhen(
			"payment_intent_canceled_at_check",
			{ when: table.status.eq("CANCELED"), require: table.canceledAt },
		),
		paymentIntentsCustomerIdCustomersIdFk0ForeignKey: foreignKey(
			"payment_intents_customer_id_customers_id_fk_0",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
		paymentIntentsSubscriptionIdSubscriptionsIdFk1ForeignKey: foreignKey(
			"payment_intents_subscription_id_subscriptions_id_fk_1",
		)
			.columns(table.subscriptionId)
			.references((schema) => schema.subscriptionSchema!.id!)
			.onDelete("set_null"),
		paymentIntentsInvoiceIdInvoicesIdFk2ForeignKey: foreignKey(
			"payment_intents_invoice_id_invoices_id_fk_2",
		)
			.columns(table.invoiceId)
			.references((schema) => schema.invoiceSchema!.id!)
			.onDelete("set_null"),
		paymentIntentTerminalFreeze: freezeWhen(table.status, ["SUCCEEDED"], {
			writable: [table.providerMetadata, table.lastError, table.updatedAt],
		}),
		paymentIntentsTestClockIdxIndex: index("payment_intents_test_clock_idx").on(
			table.testClockId,
		),
		paymentIntentsTestClockIdTestClocksIdFk0ForeignKey: foreignKey(
			"payment_intents_test_clock_id_test_clocks_id_fk_0",
		)
			.columns(table.testClockId)
			.references((schema) => schema.testClockSchema!.id!)
			.onDelete("restrict"),
	}),
);

const progressBeforeFold = defineTable(
	"payment_intent_progress",
	{
		paymentIntentId: column.uuid("payment_intent_id").primaryKey(),
		latestAttemptId: column.uuid("latest_attempt_id"),
		amountReceived: column.bigint("amount_received").default(0n).notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		paymentIntentProgressAmountReceivedCheck: nonNegative(
			"payment_intent_progress_amount_received_check",
			table.amountReceived,
		),
		paymentIntentProgressLatestAttemptIdx: index(
			"payment_intent_progress_latest_attempt_idx",
		).on(table.latestAttemptId),
		paymentIntentProgressPaymentIntentFk: foreignKey(
			"payment_intent_progress_payment_intent_fk",
		)
			.columns(table.paymentIntentId)
			.references((schema) => schema.paymentIntentSchema!.id!)
			.onDelete("restrict"),
		paymentIntentProgressLatestAttemptFk: foreignKey(
			"payment_intent_progress_latest_attempt_fk",
		)
			.columns(table.latestAttemptId)
			.references((schema) => schema.paymentAttemptSchema!.id!)
			.onDelete("restrict"),
	}),
);

const schemaBeforeFold = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: {
		...resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables,
		paymentIntentSchema: paymentIntentsBeforeFold,
		paymentIntentProgressSchema: progressBeforeFold,
	},
	plugins: [],
});

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"the payment intent progress fold step on %s",
	(engine) => {
		let db: MigratedDatabase;
		const dialect = engine === "postgres:16" ? "postgres" : "mysql";
		const customerId = randomUUID();
		const paid = { intent: randomUUID(), attempt: randomUUID() };
		const pending = { intent: randomUUID(), attempt: randomUUID() };
		const unstarted = randomUUID();

		const insertIntent = (
			id: string,
			fields: { status?: string; dunning_attempt?: number } = {},
		) =>
			db.insert("payment_intents", {
				currency: "KES",
				id,
				customer_id: customerId,
				amount: 150_000,
				phone_number: "254708374149",
				payment_provider: "DARAJA",
				...fields,
			});

		const insertAttempt = (id: string, intentId: string, status: string) =>
			db.insert("payment_attempts", {
				id,
				payment_intent_id: intentId,
				provider: "DARAJA",
				network: "mpesa",
				account: "174379",
				flow: "PUSH_PROMPT",
				status,
				amount: 150_000,
				currency: "KES",
				asset_id: "KES",
				asset_symbol: "KES",
				asset_decimals: 2,
				asset_unit: "KES",
				asset_amount: "150000",
			});

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaBeforeFold);
			await db.insert("customers", {
				id: customerId,
				first_name: "Amina",
				email: `${customerId}@example.com`,
			});
			await insertIntent(paid.intent, { dunning_attempt: 2 });
			await insertIntent(pending.intent, { status: "PROCESSING" });
			await insertIntent(unstarted);
			await insertAttempt(paid.attempt, paid.intent, "SUCCEEDED");
			await insertAttempt(pending.attempt, pending.intent, "PENDING");
			await db.insert("payment_intent_progress", {
				payment_intent_id: paid.intent,
				latest_attempt_id: paid.attempt,
				amount_received: 150_000,
			});
			await db.insert("payment_intent_progress", {
				payment_intent_id: pending.intent,
				latest_attempt_id: pending.attempt,
			});
			await db.update(
				"payment_intents",
				{
					status: "SUCCEEDED",
					completed_at: new Date("2026-11-20T09:00:00.000Z"),
				},
				{ id: paid.intent },
			);
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("moves each intent's latest attempt and received amount onto the intent, drops the side table and leaves nothing to plan", async () => {
			await db.apply(await db.plan());
			expect(await paymentIntentProgressFold.isApplied(db.query, dialect)).toBe(
				false,
			);
			const [copy] = paymentIntentProgressFold.statements(dialect, null);
			await db.query(copy!.sql);

			expect(
				await runPendingSteps(
					{
						query: db.query,
						dialect,
						steps: [paymentIntentProgressFold],
						schemaTables: new Set(["payment_intents"]),
						rerun: "npx @senly/cli migrate",
					},
					"after_diff",
				),
			).toEqual([paymentIntentProgressFold.id]);

			const folded = await Promise.all(
				[paid.intent, pending.intent, unstarted].map(async (id) => {
					const [row] = await db.select("payment_intents", { id });
					return {
						latest_attempt_id: row?.latest_attempt_id ?? null,
						amount_received: Number(row?.amount_received),
						status: row?.status,
					};
				}),
			);
			expect(folded).toEqual([
				{
					latest_attempt_id: paid.attempt,
					amount_received: 150_000,
					status: "SUCCEEDED",
				},
				{
					latest_attempt_id: pending.attempt,
					amount_received: 0,
					status: "PROCESSING",
				},
				{
					latest_attempt_id: null,
					amount_received: 0,
					status: "REQUIRES_CONFIRMATION",
				},
			]);
			expect(await paymentIntentProgressFold.isApplied(db.query, dialect)).toBe(
				true,
			);
			expect(
				(await db.plan()).statements.filter(
					(entry) => entry.kind !== "registry",
				),
			).toEqual([]);
		}, 300_000);
	},
);

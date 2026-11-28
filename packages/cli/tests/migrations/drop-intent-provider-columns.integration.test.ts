import { randomUUID } from "node:crypto";

import type { QueryFn } from "@senly/schema/engine";
import { buildSchema } from "@senly/schema/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SENLY_TABLES_VERSION } from "@/core/db/schema";
import {
	attemptLastError,
	attemptProviderMetadata,
	attemptProviderTransactionId,
} from "@/core/payments/attempts/intent-provider-state";
import { servePaymentIntent } from "@/core/payments/attempts/served-intent";
import { resolveSenlyTablesAtVersion } from "@/core/schema-registry";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	refusalOf,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

import { runPendingSteps } from "../../src/migrations/run-steps";
import { dropIntentProviderColumns } from "../../src/migrations/steps/2026-11-26-02-drop-intent-provider-columns";
import { paymentIntentsWithLegacyColumns } from "./receipt-before-schema";

const WRITE = /^\s*(alter|update|insert|create|drop)\b/i;

const current = resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables;

const schemaBeforeDrop = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: {
		...current,
		paymentIntentSchema: paymentIntentsWithLegacyColumns(),
	},
	plugins: [],
});

const DROPPED_COLUMNS = [
	"phone_number",
	"payment_provider",
	"provider_transaction_id",
	"provider_metadata",
	"last_error",
];

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"the drop intent provider columns step on %s",
	(engine) => {
		let db: MigratedDatabase;
		const dialect = engine === "postgres:16" ? "postgres" : "mysql";
		const schemaOf = dialect === "postgres" ? "current_schema()" : "database()";
		const succeededAt = new Date("2026-11-20T09:00:00.000Z");
		const expiresAt = new Date("2026-11-27T09:00:00.000Z");
		const ids = {
			customer: randomUUID(),
			unconfirmed: randomUUID(),
			unconfirmedNullMeta: randomUUID(),
			unconfirmedWithError: randomUUID(),
			processing: randomUUID(),
			processingAttempt: randomUUID(),
			processingNullRaw: randomUUID(),
			processingNullRawAttempt: randomUUID(),
			succeededWithAttempt: randomUUID(),
			succeededAttempt: randomUUID(),
			succeededLegacy: randomUUID(),
			succeededUnsolicitedNullCheckout: randomUUID(),
			refund: randomUUID(),
			payout: randomUUID(),
			identity: randomUUID(),
			policy: randomUUID(),
			quote: randomUUID(),
			order: randomUUID(),
		};

		const insertAttempt = (
			id: string,
			intentId: string,
			fields: Record<string, string | number | Date | null>,
		) =>
			db.insert("payment_attempts", {
				id,
				payment_intent_id: intentId,
				provider: "DARAJA",
				network: "mpesa",
				account: "174379",
				flow: "PUSH_PROMPT",
				amount: 150_000,
				currency: "KES",
				asset_id: "KES",
				asset_symbol: "KES",
				asset_decimals: 2,
				asset_unit: "KES",
				asset_amount: "150000",
				...fields,
			});

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaBeforeDrop);
			await db.insert("customers", {
				id: ids.customer,
				first_name: "Amina",
				email: `${ids.customer}@example.com`,
			});
			await db.insert("payment_intents", {
				currency: "KES",
				id: ids.unconfirmed,
				customer_id: ids.customer,
				amount: 150_000,
				phone_number: "254708374149",
				payment_provider: "DARAJA",
				status: "REQUIRES_CONFIRMATION",
				metadata: JSON.stringify({ order_ref: "ORD-1" }),
			});
			await db.insert("payment_intents", {
				currency: "KES",
				id: ids.unconfirmedNullMeta,
				customer_id: ids.customer,
				amount: 150_000,
				phone_number: "254708374150",
				payment_provider: "DARAJA",
				status: "REQUIRES_CONFIRMATION",
				provider_metadata: JSON.stringify({}),
				metadata: "null",
			});
			await db.insert("payment_intents", {
				currency: "KES",
				id: ids.unconfirmedWithError,
				customer_id: ids.customer,
				amount: 150_000,
				phone_number: "254708374151",
				payment_provider: "DARAJA",
				status: "REQUIRES_CONFIRMATION",
				last_error: JSON.stringify({
					code: "payment_initiation_failed",
					message: "Queue unavailable",
					timestamp: "2026-11-20T09:00:00.000Z",
				}),
			});
			await db.insert("payment_intents", {
				currency: "KES",
				id: ids.processing,
				customer_id: ids.customer,
				amount: 150_000,
				phone_number: "254711000111",
				payment_provider: "DARAJA",
				status: "PROCESSING",
				provider_transaction_id: "ws_CO_proc",
				provider_metadata: JSON.stringify({
					merchant_request_id: "mr_proc",
					custom_note: "kept",
				}),
				last_error: JSON.stringify({
					code: "pending",
					message: "Still pending",
					timestamp: "2026-11-20T09:00:00.000Z",
				}),
			});
			await insertAttempt(ids.processingAttempt, ids.processing, {
				status: "PENDING",
				provider_reference: "ws_CO_proc",
				payer_type: "phone",
				payer_identifier: "254711000111",
				raw: JSON.stringify({
					merchant_request_id: "mr_proc",
					result_code: null,
				}),
			});
			await db.update(
				"payment_intents",
				{ latest_attempt_id: ids.processingAttempt },
				{ id: ids.processing },
			);

			await db.insert("payment_intents", {
				currency: "KES",
				id: ids.processingNullRaw,
				customer_id: ids.customer,
				amount: 150_000,
				phone_number: "254711000112",
				payment_provider: "DARAJA",
				status: "PROCESSING",
				provider_transaction_id: "ws_CO_nullraw",
				provider_metadata: JSON.stringify({
					merchant_request_id: "mr_nullraw",
				}),
			});
			await insertAttempt(ids.processingNullRawAttempt, ids.processingNullRaw, {
				status: "PENDING",
				provider_reference: "ws_CO_nullraw",
				payer_type: "phone",
				payer_identifier: "254711000112",
				raw: "null",
			});
			await db.update(
				"payment_intents",
				{ latest_attempt_id: ids.processingNullRawAttempt },
				{ id: ids.processingNullRaw },
			);

			await db.insert("payment_intents", {
				currency: "KES",
				id: ids.succeededWithAttempt,
				customer_id: ids.customer,
				amount: 150_000,
				phone_number: "254711000222",
				payment_provider: "DARAJA",
				status: "SUCCEEDED",
				provider_transaction_id: "ws_CO_paid",
				provider_metadata: JSON.stringify({
					checkout_request_id: "ws_CO_paid",
					provider_receipt_number: "STK0000111",
				}),
				completed_at: succeededAt,
			});
			await insertAttempt(ids.succeededAttempt, ids.succeededWithAttempt, {
				status: "SUCCEEDED",
				provider_reference: "ws_CO_paid",
				payer_type: "phone",
				payer_identifier: "254711000222",
				asset_amount_received: "150000",
				raw: JSON.stringify({ merchant_request_id: "mr_paid" }),
			});
			await db.update(
				"payment_intents",
				{ latest_attempt_id: ids.succeededAttempt },
				{ id: ids.succeededWithAttempt },
			);

			await db.insert("payment_intents", {
				currency: "KES",
				id: ids.succeededLegacy,
				customer_id: ids.customer,
				amount: 150_000,
				phone_number: "254711000333",
				payment_provider: "DARAJA",
				status: "SUCCEEDED",
				provider_transaction_id: "ws_CO_legacy",
				provider_metadata: JSON.stringify({
					checkout_request_id: "ws_CO_legacy",
					provider_receipt_number: "STK0000222",
				}),
				completed_at: succeededAt,
			});

			await db.insert("payment_intents", {
				currency: "KES",
				id: ids.succeededUnsolicitedNullCheckout,
				customer_id: ids.customer,
				amount: 150_000,
				phone_number: "254711000444",
				payment_provider: "DARAJA",
				status: "SUCCEEDED",
				provider_transaction_id: "STK0000333",
				provider_metadata: JSON.stringify({
					checkout_request_id: null,
					provider_receipt_number: "STK0000333",
				}),
				completed_at: succeededAt,
			});

			await db.insert("refunds", {
				currency: "KES",
				id: ids.refund,
				payment_intent_id: ids.succeededWithAttempt,
				customer_id: ids.customer,
				provider: "DARAJA",
				amount: 50_000,
				status: "SUCCEEDED",
				succeeded_at: succeededAt,
			});
			await db.insert("payouts", {
				currency: "KES",
				id: ids.payout,
				customer_id: ids.customer,
				provider: "DARAJA",
				amount: 20_000,
				status: "SUCCEEDED",
				succeeded_at: succeededAt,
				recipient_identifier: "254708374149",
				originator_conversation_id: randomUUID(),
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
				allowed_providers: JSON.stringify(["DARAJA"]),
			});
			await db.insert("agent_quotes", {
				currency: "KES",
				id: ids.quote,
				agent_identity_id: ids.identity,
				authorization_policy_id: ids.policy,
				customer_id: ids.customer,
				provider: "DARAJA",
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
				provider: "DARAJA",
				status: "COMPLETED",
				total_amount: 150_000,
				approval_expires_at: expiresAt,
				line_items: "[]",
			});
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("finishes after a kill following every statement", async () => {
			expect(await dropIntentProviderColumns.isApplied(db.query, dialect)).toBe(
				false,
			);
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
						steps: [dropIntentProviderColumns],
						schemaTables: new Set(dropIntentProviderColumns.tables),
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
					expect(kills, failure).toBeLessThan(20);
				}
			}
			expect(kills).toBeGreaterThanOrEqual(4);
			expect(await dropIntentProviderColumns.isApplied(db.query, dialect)).toBe(
				true,
			);
			expect(await run(db.query)).toEqual([]);
			await db.apply(await db.plan());
		}, 300_000);

		it("drops the legacy columns, keeps no provider defaults and leaves nothing for a second migrate to plan", async () => {
			const remaining = (
				await db.query(
					`select column_name as name from information_schema.columns where table_schema = ${schemaOf} and table_name = 'payment_intents' and column_name in (${DROPPED_COLUMNS.map((c) => `'${c}'`).join(", ")})`,
				)
			).rows;
			expect(remaining).toEqual([]);

			const providerDefaults = (
				await db.query(
					`select table_name as name, column_name as col, column_default as fallback from information_schema.columns where table_schema = ${schemaOf} and column_name in ('provider', 'payment_provider') and column_default is not null`,
				)
			).rows;
			expect(providerDefaults).toEqual([]);

			const plan = await db.plan();
			expect(
				plan.statements.filter((entry) => entry.kind !== "registry"),
			).toEqual([]);
			expect(plan.refusals).toEqual([]);
		}, 120_000);

		it("preserves payer and provider data and serves KES 1,500 intents with DARAJA and phone_number", async () => {
			const serve = async (id: string) => {
				const intentId = `pi_${id}`;
				const found = await db.internal.findPaymentIntentById(intentId);
				expect(found).not.toBeNull();
				const served = await servePaymentIntent(
					{
						internalAdapter: db.internal,
						paymentRegistry: createTestPaymentRegistry(),
					},
					found!,
				);
				const payer = await db.internal.findPaymentIntentPayer(intentId);
				const attempt = (
					await db.internal.findLatestPaymentAttempts([intentId])
				).get(intentId);
				return {
					amount: served.amount,
					metadata: served.metadata,
					provider: payer?.provider,
					phone_number: payer?.phone_number,
					provider_transaction_id: attemptProviderTransactionId(attempt),
					provider_metadata: attemptProviderMetadata(attempt),
					last_error: attemptLastError(attempt),
				};
			};

			expect(await serve(ids.unconfirmed)).toMatchObject({
				amount: 150_000,
				provider: "DARAJA",
				phone_number: "254708374149",
				metadata: { order_ref: "ORD-1" },
				provider_transaction_id: null,
			});

			expect(await serve(ids.processing)).toMatchObject({
				amount: 150_000,
				provider: "DARAJA",
				phone_number: "254711000111",
				provider_transaction_id: "ws_CO_proc",
				provider_metadata: {
					merchant_request_id: "mr_proc",
					custom_note: "kept",
					checkout_request_id: "ws_CO_proc",
				},
				last_error: {
					code: "pending",
					message: "Still pending",
				},
			});

			expect(await serve(ids.succeededWithAttempt)).toMatchObject({
				amount: 150_000,
				provider: "DARAJA",
				phone_number: "254711000222",
				provider_transaction_id: "ws_CO_paid",
				provider_metadata: {
					merchant_request_id: "mr_paid",
					checkout_request_id: "ws_CO_paid",
					provider_receipt_number: "STK0000111",
				},
			});

			expect(await serve(ids.succeededLegacy)).toMatchObject({
				amount: 150_000,
				provider: "DARAJA",
				phone_number: "254711000333",
				provider_transaction_id: "ws_CO_legacy",
				provider_metadata: {
					checkout_request_id: "ws_CO_legacy",
					provider_receipt_number: "STK0000222",
				},
			});

			expect(await serve(ids.unconfirmedNullMeta)).toMatchObject({
				amount: 150_000,
				provider: "DARAJA",
				phone_number: "254708374150",
				metadata: {},
				provider_transaction_id: null,
			});
			expect(
				await db.internal.listPaymentAttemptsForIntent(
					`pi_${ids.unconfirmedNullMeta}`,
				),
			).toEqual([]);

			const errorAttempts = await db.internal.listPaymentAttemptsForIntent(
				`pi_${ids.unconfirmedWithError}`,
			);
			expect(errorAttempts).toHaveLength(1);
			expect(errorAttempts[0]?.status).toBe("FAILED");
			expect(await serve(ids.unconfirmedWithError)).toMatchObject({
				phone_number: "254708374151",
				last_error: { code: "payment_initiation_failed" },
			});

			const processingAttempt = await db.internal.findPaymentAttempt(
				ids.processingAttempt,
			);
			expect(processingAttempt?.raw).toEqual({
				merchant_request_id: "mr_proc",
				custom_note: "kept",
				result_code: null,
			});

			expect(await serve(ids.processingNullRaw)).toMatchObject({
				provider_transaction_id: "ws_CO_nullraw",
				provider_metadata: {
					merchant_request_id: "mr_nullraw",
					checkout_request_id: "ws_CO_nullraw",
				},
			});

			const legacyAttempts = await db.internal.listPaymentAttemptsForIntent(
				`pi_${ids.succeededLegacy}`,
			);
			expect(legacyAttempts[0]?.asset_amount_received).toBe(150_000n);

			const unsolicitedAttempts =
				await db.internal.listPaymentAttemptsForIntent(
					`pi_${ids.succeededUnsolicitedNullCheckout}`,
				);
			expect(unsolicitedAttempts[0]?.flow).toBe("UNSOLICITED");
			expect(unsolicitedAttempts[0]?.asset_amount_received).toBe(150_000n);
		}, 120_000);

		it("still refuses UPDATE on frozen payment_intents, refunds, payouts and agent_orders", async () => {
			const refusals = await Promise.all([
				refusalOf(
					db.update(
						"payment_intents",
						{ description: "tampered" },
						{ id: ids.succeededWithAttempt },
					),
				),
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
				"guard",
			]);
		});
	},
);

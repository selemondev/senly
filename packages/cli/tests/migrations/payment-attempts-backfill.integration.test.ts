import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runWithTransaction } from "@/core/context/transaction";
import { planStkAttemptSync } from "@/core/payments/attempts/stk-attempts";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	refusalOf,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import type { SqlDialect } from "../../src/commands/database";
import {
	MIGRATIONS_TABLE,
	refusePendingSteps,
	runPendingSteps,
	type StepRun,
} from "../../src/migrations/run-steps";
import type { MigrationStep } from "../../src/migrations/step";
import { paymentAttemptsBackfill } from "../../src/migrations/steps/2026-11-20-01-payment-attempts-backfill";

const STEP_ID = "2026-11-20-01-payment-attempts-backfill";
const CUSTOMER = "01937a00-0000-7000-8000-000000000001";
const RECEIPT = "01937a00-0000-7000-8000-0000000000aa";
const PHONE = "254708374149";
const CREATED = new Date("2026-11-20T08:00:00.000Z");
const UPDATED = new Date("2026-11-20T09:00:00.000Z");

const intentId = (n: number) =>
	`01937a00-0000-7000-8000-0000000001${String(n).padStart(2, "0")}`;
const APP_WRITTEN = intentId(15);
const FULL_WINDOW = {
	after: "00000000-0000-0000-0000-000000000000",
	upTo: "ffffffff-ffff-ffff-ffff-ffffffffffff",
};

const INTENTS: Record<string, Record<string, unknown>> = {
	never_confirmed: { status: "REQUIRES_CONFIRMATION" },
	released: {
		status: "REQUIRES_CONFIRMATION",
		provider_metadata: { initiation_attempt: "att-2" },
	},
	not_sent: {
		status: "PROCESSING",
		provider_metadata: { initiation_attempt: "att-3" },
	},
	sent: {
		status: "PROCESSING",
		provider_metadata: {
			initiation_attempt: "att-4",
			initiation_sent_attempt: "att-4",
			initiation_sent_at: "2026-11-20T08:04:00.000Z",
		},
	},
	unknown: {
		status: "PROCESSING",
		last_error: { code: "provider_outcome_unknown" },
		provider_metadata: {
			initiation_attempt: "att-5",
			initiation_sent_attempt: "att-5",
			initiation_sent_at: "2026-11-20T08:05:00.000Z",
			initiation_outcome: "unknown",
		},
	},
	pending: {
		status: "PROCESSING",
		provider_transaction_id: "ws_CO_PENDING",
		dunning_attempt: 2,
		provider_metadata: {
			initiation_attempt: "att-6",
			initiation_sent_attempt: "att-6",
			initiation_sent_at: "2026-11-20T08:06:00.000Z",
			prompt_attempt: "att-6",
			prompt_sent_at: "2026-11-20T08:06:30.000Z",
			merchant_request_id: "mr-6",
			checkout_request_id: "ws_CO_PENDING",
			earlier_checkout_request_ids: ["ws_CO_EARLY_1", "ws_CO_EARLY_2"],
			prompt_phone_numbers: {
				ws_CO_EARLY_1: "254700000001",
				ws_CO_PENDING: PHONE,
			},
		},
	},
	reconfirmed: {
		status: "PROCESSING",
		provider_transaction_id: "ws_CO_OLD",
		provider_metadata: {
			initiation_attempt: "att-7b",
			prompt_attempt: "att-7a",
			prompt_sent_at: "2026-11-20T08:07:00.000Z",
			checkout_request_id: "ws_CO_OLD",
			result_code: 1032,
			result_desc: "Request cancelled by user",
		},
	},
	succeeded_stk: {
		status: "SUCCEEDED",
		completed_at: UPDATED,
		provider_transaction_id: "ws_CO_PAID",
		provider_metadata: {
			merchant_request_id: "mr-8",
			checkout_request_id: "ws_CO_PAID",
			result_code: 0,
			result_desc: "The service request is processed successfully.",
		},
	},
	succeeded_paybill: {
		status: "SUCCEEDED",
		completed_at: UPDATED,
		provider_transaction_id: "TKA1B2C3D4",
		provider_metadata: { provider_receipt_number: "TKA1B2C3D4" },
	},
	balance_funding: {
		status: "SUCCEEDED",
		completed_at: UPDATED,
		provider_transaction_id: "TKB5C6D7E8",
		provider_metadata: { payment_receipt_id: `rcpt_${RECEIPT}` },
		metadata: {
			kind: "balance_funding",
			payment_receipt_id: `rcpt_${RECEIPT}`,
		},
	},
	failed: {
		status: "FAILED",
		provider_transaction_id: "ws_CO_FAILED",
		last_error: { code: "payment_failed" },
		provider_metadata: {
			initiation_attempt: "att-11",
			prompt_attempt: "att-11",
			prompt_sent_at: "2026-11-20T08:11:00.000Z",
			checkout_request_id: "ws_CO_FAILED",
			result_code: 1037,
		},
	},
	canceled: {
		status: "CANCELED",
		canceled_at: UPDATED,
		provider_metadata: { initiation_attempt: "att-12" },
	},
	canceled_unconfirmed: { status: "CANCELED", canceled_at: UPDATED },
	unreadable_metadata: { status: "PROCESSING", provider_metadata: ["x"] },
	app_written: {
		status: "PROCESSING",
		provider_metadata: { initiation_attempt: "att-15" },
	},
	not_paid_balance_funding: {
		status: "REQUIRES_CONFIRMATION",
		metadata: {
			kind: "balance_funding",
			payment_receipt_id: `rcpt_${RECEIPT}`,
		},
	},
	shares_checkout: {
		status: "PROCESSING",
		provider_metadata: {
			initiation_attempt: "att-17",
			earlier_checkout_request_ids: ["ws_CO_EARLY_1"],
		},
	},
	reconfirmed_prompted: {
		status: "PROCESSING",
		provider_transaction_id: "ws_CO_NEW",
		provider_metadata: {
			initiation_attempt: "att-18b",
			initiation_sent_attempt: "att-18b",
			initiation_sent_at: "2026-11-20T08:18:00.000Z",
			prompt_attempt: "att-18b",
			prompt_sent_at: "2026-11-20T08:18:30.000Z",
			merchant_request_id: "mr-18b",
			checkout_request_id: "ws_CO_NEW",
			result_code: 1032,
			result_desc: "Request cancelled by user",
			provider_callback_id: "pcb-18a",
		},
	},
};

const NAMES = Object.keys(INTENTS);
const nameOf = (id: unknown) => NAMES[Number(String(id).slice(-2)) - 1];

const asJson = (value: unknown) =>
	typeof value === "string" ? JSON.parse(value) : value;

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"payment attempts backfill on %s",
	(engine) => {
		const dialect: SqlDialect = engine.startsWith("postgres")
			? "postgres"
			: "mysql";
		const sentAtText =
			dialect === "postgres"
				? `to_char(sent_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
				: "date_format(sent_at, '%Y-%m-%dT%H:%i:%s.000Z')";
		let db: MigratedDatabase;

		const stepRun = (
			mpesaAccount: string | null,
			steps: readonly MigrationStep[] = [paymentAttemptsBackfill],
		): StepRun => ({
			query: db.query,
			dialect,
			steps,
			schemaTables: new Set([
				"customers",
				"payment_intents",
				"payment_attempts",
				"payment_intent_progress",
			]),
			settings: { mpesaAccount },
			rerun: "npx @senly/cli migrate",
		});
		let appAttemptId: string;

		const rows = async (sql: string) => (await db.query(sql)).rows;

		const snapshot = async () => ({
			attempts: await rows("select * from payment_attempts order by id"),
			progress: await rows(
				"select * from payment_intent_progress order by payment_intent_id",
			),
		});

		const reset = async () => {
			await db.query(
				`delete from payment_intent_progress where payment_intent_id <> '${APP_WRITTEN}'`,
			);
			await db.query(
				`delete from payment_attempts where payment_intent_id <> '${APP_WRITTEN}'`,
			);
			await db.query(`delete from ${MIGRATIONS_TABLE}`);
		};

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout([]));
			await db.insert("customers", {
				id: CUSTOMER,
				first_name: "Amina",
				email: "amina@example.com",
			});
			await db.insert("payment_receipts", {
				id: RECEIPT,
				payment_provider: "DARAJA",
				provider_transaction_id: "TKB5C6D7E8",
				payment_reference: "INV-0001",
				amount: 150_000,
				provider_transaction_time: "20261120090000",
				provider_recorded_at: UPDATED,
				receiver_account_id: "174379",
				payer_phone_number: PHONE,
				raw_payload: JSON.stringify({ TransID: "TKB5C6D7E8" }),
			});
			for (const [index, name] of NAMES.entries()) {
				const { provider_metadata, metadata, last_error, ...fields } =
					INTENTS[name] ?? {};
				await db.insert("payment_intents", {
					id: intentId(index + 1),
					customer_id: CUSTOMER,
					amount: 150_000,
					phone_number: PHONE,
					payment_provider: "DARAJA",
					created_at: CREATED,
					updated_at: UPDATED,
					provider_metadata:
						provider_metadata === undefined
							? null
							: JSON.stringify(provider_metadata),
					metadata: metadata === undefined ? null : JSON.stringify(metadata),
					last_error:
						last_error === undefined ? null : JSON.stringify(last_error),
					...fields,
				});
			}
			const appAttempt = await runWithTransaction(db.adapter, () =>
				db.internal.createPaymentAttempt({
					payment_intent_id: `pi_${APP_WRITTEN}`,
					provider: "DARAJA",
					network: "mpesa",
					account: "174379",
					flow: "PUSH_PROMPT",
					payer_type: "phone",
					payer_identifier: PHONE,
					amount: 150_000,
					currency: "KES",
					asset_id: "KES",
					asset_symbol: "KES",
					asset_decimals: 2,
					asset_unit: "KES",
					asset_amount: 150_000n,
				}),
			);
			appAttemptId = appAttempt.id.replace(/^pat_/, "");
		}, 600_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("refuses with mpesa_account_missing and changes nothing when no account is set", async () => {
			await expect(refusePendingSteps(stepRun(null))).rejects.toMatchObject({
				reason: "mpesa_account_missing",
				rows: expect.arrayContaining([
					["Payments", "13 payment intents need an attempt row"],
					["State", "Nothing was changed."],
				]),
			});
			expect(
				await rows(
					`select id from payment_attempts where payment_intent_id <> '${APP_WRITTEN}'`,
				),
			).toEqual([]);
		});

		it("records one attempt per initiation, one progress row per intent, and changes no payment_intents row", async () => {
			const intentsBefore = await rows(
				"select * from payment_intents order by id",
			);
			expect(await runPendingSteps(stepRun("174379"), "after_diff")).toEqual([
				STEP_ID,
			]);
			expect(await rows("select * from payment_intents order by id")).toEqual(
				intentsBefore,
			);

			const attempts = (
				await rows(
					`select payment_intent_id, provider, network, account, flow, status, reference, provider_reference, payer_type, payer_identifier, amount, currency, asset_id, asset_symbol, asset_decimals, asset_unit, asset_amount, asset_offset, asset_amount_received, raw, last_error, receipt_id, dunning_attempt, ${sentAtText} as sent_at from payment_attempts where payment_intent_id <> '${APP_WRITTEN}'`,
				)
			)
				.map((row) => ({
					intent: nameOf(row.payment_intent_id),
					fixed: [
						row.provider,
						row.network,
						row.account,
						row.payer_type,
						Number(row.amount),
						row.currency,
						row.asset_id,
						row.asset_symbol,
						Number(row.asset_decimals),
						row.asset_unit,
						String(row.asset_amount),
						String(row.asset_offset),
					],
					flow: row.flow,
					status: row.status,
					reference: row.reference,
					providerReference: row.provider_reference,
					payer: row.payer_identifier,
					received: String(row.asset_amount_received),
					raw: asJson(row.raw),
					lastError: asJson(row.last_error),
					receipt: row.receipt_id,
					dunning: row.dunning_attempt,
					sentAt: row.sent_at,
				}))
				.sort((a, b) =>
					`${a.intent}:${a.providerReference}:${a.status}`.localeCompare(
						`${b.intent}:${b.providerReference}:${b.status}`,
					),
				);
			const fixed = [
				"DARAJA",
				"mpesa",
				"174379",
				"phone",
				150_000,
				"KES",
				"KES",
				"KES",
				2,
				"KES",
				"150000",
				"0",
			];
			const attempt = (fields: Record<string, unknown>) => ({
				fixed,
				reference: null,
				providerReference: null,
				payer: PHONE,
				received: "0",
				raw: null,
				lastError: null,
				receipt: null,
				dunning: null,
				sentAt: null,
				...fields,
			});
			expect(attempts).toEqual([
				attempt({
					intent: "balance_funding",
					flow: "UNSOLICITED",
					status: "SUCCEEDED",
					providerReference: "TKB5C6D7E8",
					received: "150000",
					receipt: RECEIPT,
				}),
				attempt({
					intent: "canceled",
					flow: "PUSH_PROMPT",
					status: "SUPERSEDED",
					reference: `pi_${intentId(12)}`,
					raw: { initiation_attempt: "att-12" },
				}),
				attempt({
					intent: "failed",
					flow: "PUSH_PROMPT",
					status: "FAILED",
					reference: `pi_${intentId(11)}`,
					providerReference: "ws_CO_FAILED",
					raw: { initiation_attempt: "att-11", result_code: 1037 },
					lastError: { code: "payment_failed" },
					sentAt: "2026-11-20T08:11:00.000Z",
				}),
				attempt({
					intent: "not_sent",
					flow: "PUSH_PROMPT",
					status: "STARTED",
					reference: `pi_${intentId(3)}`,
					raw: { initiation_attempt: "att-3" },
				}),
				attempt({
					intent: "pending",
					flow: "PUSH_PROMPT",
					status: "SUPERSEDED",
					providerReference: "ws_CO_EARLY_1",
					payer: "254700000001",
				}),
				attempt({
					intent: "pending",
					flow: "PUSH_PROMPT",
					status: "SUPERSEDED",
					providerReference: "ws_CO_EARLY_2",
				}),
				attempt({
					intent: "pending",
					flow: "PUSH_PROMPT",
					status: "PENDING",
					reference: `pi_${intentId(6)}`,
					providerReference: "ws_CO_PENDING",
					raw: { initiation_attempt: "att-6", merchant_request_id: "mr-6" },
					dunning: 2,
					sentAt: "2026-11-20T08:06:00.000Z",
				}),
				attempt({
					intent: "reconfirmed_prompted",
					flow: "PUSH_PROMPT",
					status: "PENDING",
					reference: `pi_${intentId(18)}`,
					providerReference: "ws_CO_NEW",
					raw: { initiation_attempt: "att-18b", merchant_request_id: "mr-18b" },
					sentAt: "2026-11-20T08:18:00.000Z",
				}),
				attempt({
					intent: "reconfirmed",
					flow: "PUSH_PROMPT",
					status: "STARTED",
					reference: `pi_${intentId(7)}`,
					raw: { initiation_attempt: "att-7b" },
				}),
				attempt({
					intent: "reconfirmed",
					flow: "PUSH_PROMPT",
					status: "SUPERSEDED",
					providerReference: "ws_CO_OLD",
					raw: {
						result_code: 1032,
						result_desc: "Request cancelled by user",
					},
				}),
				attempt({
					intent: "released",
					flow: "PUSH_PROMPT",
					status: "FAILED",
					reference: `pi_${intentId(2)}`,
					raw: { initiation_attempt: "att-2" },
				}),
				attempt({
					intent: "sent",
					flow: "PUSH_PROMPT",
					status: "STARTED",
					reference: `pi_${intentId(4)}`,
					raw: { initiation_attempt: "att-4" },
					sentAt: "2026-11-20T08:04:00.000Z",
				}),
				attempt({
					intent: "shares_checkout",
					flow: "PUSH_PROMPT",
					status: "STARTED",
					reference: `pi_${intentId(17)}`,
					raw: { initiation_attempt: "att-17" },
				}),
				attempt({
					intent: "shares_checkout",
					flow: "PUSH_PROMPT",
					status: "SUPERSEDED",
					raw: { held_provider_reference: "ws_CO_EARLY_1" },
				}),
				attempt({
					intent: "succeeded_paybill",
					flow: "UNSOLICITED",
					status: "SUCCEEDED",
					providerReference: "TKA1B2C3D4",
					received: "150000",
				}),
				attempt({
					intent: "succeeded_stk",
					flow: "PUSH_PROMPT",
					status: "SUCCEEDED",
					reference: `pi_${intentId(8)}`,
					providerReference: "ws_CO_PAID",
					received: "150000",
					raw: {
						merchant_request_id: "mr-8",
						result_code: 0,
						result_desc: "The service request is processed successfully.",
					},
				}),
				attempt({
					intent: "unknown",
					flow: "PUSH_PROMPT",
					status: "OUTCOME_UNKNOWN",
					reference: `pi_${intentId(5)}`,
					raw: { initiation_attempt: "att-5" },
					lastError: { code: "provider_outcome_unknown" },
					sentAt: "2026-11-20T08:05:00.000Z",
				}),
			]);

			const progress = await rows(
				"select p.payment_intent_id, p.amount_received, a.status, a.provider_reference from payment_intent_progress p left join payment_attempts a on a.id = p.latest_attempt_id order by p.payment_intent_id",
			);
			expect(
				progress.map((row) => [
					nameOf(row.payment_intent_id),
					Number(row.amount_received),
					row.status ?? null,
					row.provider_reference ?? null,
				]),
			).toEqual([
				["never_confirmed", 0, null, null],
				["released", 0, "FAILED", null],
				["not_sent", 0, "STARTED", null],
				["sent", 0, "STARTED", null],
				["unknown", 0, "OUTCOME_UNKNOWN", null],
				["pending", 0, "PENDING", "ws_CO_PENDING"],
				["reconfirmed", 0, "STARTED", null],
				["succeeded_stk", 150_000, "SUCCEEDED", "ws_CO_PAID"],
				["succeeded_paybill", 150_000, "SUCCEEDED", "TKA1B2C3D4"],
				["balance_funding", 150_000, "SUCCEEDED", "TKB5C6D7E8"],
				["failed", 0, "FAILED", "ws_CO_FAILED"],
				["canceled", 0, "SUPERSEDED", null],
				["canceled_unconfirmed", 0, null, null],
				["unreadable_metadata", 0, null, null],
				["app_written", 0, "STARTED", null],
				["not_paid_balance_funding", 0, null, null],
				["shares_checkout", 0, "STARTED", null],
				["reconfirmed_prompted", 0, "PENDING", "ws_CO_NEW"],
			]);
			expect(
				(
					await rows(
						`select id from payment_attempts where payment_intent_id = '${APP_WRITTEN}'`,
					)
				).map((row) => String(row.id)),
			).toEqual([appAttemptId]);
			expect(
				await rows(
					"select payment_intent_id from payment_attempts where status in ('STARTED', 'PENDING', 'OUTCOME_UNKNOWN') group by payment_intent_id having count(*) > 1",
				),
			).toEqual([]);
			expect(
				(
					await rows(
						`select id from payment_attempts where payment_intent_id = '${intentId(8)}'`,
					)
				).map((row) => String(row.id)),
			).toEqual(["f2617ba8-6426-8a4a-8439-688fff9f94aa"]);
		});

		it("writes a re-confirmed prompt's attempt as the dual-write plans it", async () => {
			const fixture = INTENTS.reconfirmed_prompted!;
			const [planned] = planStkAttemptSync(
				{
					id: `pi_${intentId(18)}`,
					status: String(fixture.status),
					amount: 150_000,
					currency: "KES",
					phone_number: PHONE,
					provider_transaction_id: String(fixture.provider_transaction_id),
					provider_metadata: fixture.provider_metadata,
					last_error: null,
					dunning_attempt: null,
					status_checked_at: null,
					reconciliation_required_at: null,
					metadata: {},
				},
				[],
				"174379",
			);
			const [row] = await rows(
				`select status, provider_reference, payer_identifier, raw, last_error, ${sentAtText} as sent_at from payment_attempts where payment_intent_id = '${intentId(18)}'`,
			);
			expect(planned).toEqual(
				expect.objectContaining({
					kind: "create",
					to: row?.status,
					insert: expect.objectContaining({
						provider_reference: row?.provider_reference,
						payer_identifier: row?.payer_identifier,
						raw: asJson(row?.raw),
						last_error: asJson(row?.last_error),
						sent_at: new Date(String(row?.sent_at)),
					}),
				}),
			);
		});

		it("inserts nothing on a second run", async () => {
			const before = await snapshot();
			expect(await runPendingSteps(stepRun("174379"), "after_diff")).toEqual(
				[],
			);
			for (const statement of paymentAttemptsBackfill.statements(
				dialect,
				{ mpesaAccount: "174379" },
				FULL_WINDOW,
			)) {
				await db.query(statement.sql, statement.params ?? []);
			}
			expect(await snapshot()).toEqual(before);
		});

		it("gives the clean run's rows when killed after any statement and run again", async () => {
			const clean = await snapshot();
			const statements = paymentAttemptsBackfill.statements(
				dialect,
				{ mpesaAccount: "174379" },
				FULL_WINDOW,
			);
			for (let done = 1; done <= statements.length; done++) {
				await reset();
				for (const statement of statements.slice(0, done)) {
					await db.query(statement.sql, statement.params ?? []);
				}
				expect(await runPendingSteps(stepRun("174379"), "after_diff")).toEqual([
					STEP_ID,
				]);
				expect(await snapshot()).toEqual(clean);
			}
		});

		it("gives the same rows in windows of three intents as in one window", async () => {
			const clean = await snapshot();
			await reset();
			const windowed: MigrationStep = {
				...paymentAttemptsBackfill,
				window: { table: "payment_intents", size: 3 },
			};
			expect(
				await runPendingSteps(stepRun("174379", [windowed]), "after_diff"),
			).toEqual([STEP_ID]);
			expect(await snapshot()).toEqual(clean);
		});

		it("leaves the freeze trigger rejecting UPDATE of a paid intent", async () => {
			expect(
				await refusalOf(
					db.update("payment_intents", { amount: 1 }, { id: intentId(8) }),
				),
			).toEqual({
				kind: "guard",
				text: expect.stringContaining("payment_intents"),
			});
		});

		it("runs a pending step once and records its id", async () => {
			const statements: string[] = [];
			const facility: MigrationStep = {
				id: "2026-11-20-99-facility-check",
				position: "after_diff",
				tables: ["customers"],
				statements: () => [{ sql: "select 1 as one" }],
				isApplied: async () => false,
			};
			const counted: StepRun = {
				...stepRun("174379", [facility]),
				query: (sql, params) => {
					if (sql === "select 1 as one") statements.push(sql);
					return db.query(sql, params);
				},
			};
			expect(await runPendingSteps(counted, "before_diff")).toEqual([]);
			expect(await runPendingSteps(counted, "after_diff")).toEqual([
				facility.id,
			]);
			expect(await runPendingSteps(counted, "after_diff")).toEqual([]);
			expect(statements).toEqual(["select 1 as one"]);
			expect(
				(await rows(`select id from ${MIGRATIONS_TABLE} order by id`)).map(
					(row) => row.id,
				),
			).toEqual([STEP_ID, facility.id]);
		});

		it("refuses a step that names a table the billing file does not declare", async () => {
			const misnamed: MigrationStep = {
				id: "2026-11-20-98-misnamed",
				position: "after_diff",
				tables: ["customers", "custmers"],
				statements: () => [{ sql: "select 1 as one" }],
				isApplied: async () => false,
			};
			await expect(
				runPendingSteps(stepRun("174379", [misnamed]), "after_diff"),
			).rejects.toMatchObject({
				reason: "internal_error",
				rows: expect.arrayContaining([["Undeclared", "custmers"]]),
			});
		});
	},
);

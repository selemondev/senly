import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getAdapterOperations } from "@/core/db/hooks";
import { attemptIntentParity, checkInvariants } from "@/core/invariants";
import type { PaymentIntentAttemptsRow } from "@/core/invariants";
import type { ParityDatabase } from "@/core/payments/attempts/parity-snapshot";
import { readAttemptIntentParity } from "@/core/payments/attempts/parity-snapshot";
import { runCaseEndChecks } from "@/test-support/case-invariants";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";
import type { TestDatabase } from "@/test-support/pg-harness";
import { createTestDatabase } from "@/test-support/pg-harness";

const PHONE = "254708374149";
const CHECKED = new Date("2026-11-20T09:00:00.000Z");

const promptStored = (checkoutRequestId: string) => ({
	initiation_attempt: "k1",
	initiation_sent_attempt: "k1",
	initiation_sent_at: CHECKED.toISOString(),
	prompt_attempt: "k1",
	prompt_sent_at: CHECKED.toISOString(),
	checkout_request_id: checkoutRequestId,
	prompt_phone_numbers: { [checkoutRequestId]: PHONE },
});

const sentWithoutPrompt = (checkoutRequestId: string) => ({
	initiation_attempt: "k1",
	initiation_sent_attempt: "k1",
	initiation_sent_at: CHECKED.toISOString(),
	prompt_phone_numbers: { [checkoutRequestId]: PHONE },
});

type Rows = {
	customer: Record<string, unknown>;
	intent: Record<string, unknown>;
	earlierAttempts: Record<string, unknown>[];
	attempt: Record<string, unknown>;
	progress: Record<string, unknown>;
};

const pendingIntentRows = (
	metadata: (checkoutRequestId: string) => Record<string, unknown>,
): Rows => {
	const customerId = uuidv7();
	const intentId = uuidv7();
	const attemptId = uuidv7();
	const checkoutRequestId = `ws_CO_${intentId}`;
	return {
		customer: {
			id: customerId,
			first_name: "Amina",
			email: `${customerId}@example.com`,
		},
		intent: {
			id: intentId,
			customer_id: customerId,
			amount: 150_000,
			phone_number: PHONE,
			payment_provider: "DARAJA",
			status: "PROCESSING",
			provider_transaction_id: checkoutRequestId,
			provider_metadata: JSON.stringify(metadata(checkoutRequestId)),
			status_checked_at: CHECKED,
		},
		earlierAttempts: [],
		attempt: {
			id: attemptId,
			payment_intent_id: intentId,
			provider: "DARAJA",
			network: "mpesa",
			account: "174379",
			flow: "PUSH_PROMPT",
			status: "PENDING",
			reference: `pi_${intentId}`,
			provider_reference: checkoutRequestId,
			payer_type: "phone",
			payer_identifier: PHONE,
			amount: 150_000,
			currency: "KES",
			asset_id: "KES",
			asset_symbol: "KES",
			asset_decimals: 2,
			asset_unit: "KES",
			asset_amount: "150000",
			checked_at: CHECKED,
		},
		progress: { payment_intent_id: intentId, latest_attempt_id: attemptId },
	};
};

const retriedIntentRows = (): Rows => {
	const earlierCheckoutRequestId = `ws_CO_${uuidv7()}`;
	const rows = pendingIntentRows((checkoutRequestId) => ({
		...promptStored(checkoutRequestId),
		earlier_checkout_request_ids: [earlierCheckoutRequestId],
		prompt_phone_numbers: {
			[earlierCheckoutRequestId]: PHONE,
			[checkoutRequestId]: PHONE,
		},
	}));
	return {
		...rows,
		earlierAttempts: [
			{
				...rows.attempt,
				id: uuidv7(),
				status: "SUPERSEDED",
				provider_reference: earlierCheckoutRequestId,
			},
		],
	};
};

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"readAttemptIntentParity on %s",
	(engine) => {
		let db: MigratedDatabase;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout([]));
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		const insert = async (rows: Rows) => {
			await db.insert("customers", rows.customer);
			await db.insert("payment_intents", rows.intent);
			for (const attempt of [...rows.earlierAttempts, rows.attempt]) {
				await db.insert("payment_attempts", attempt);
			}
			await db.insert("payment_intent_progress", rows.progress);
			return `pi_${String(rows.intent.id)}`;
		};

		const own = (
			rows: readonly PaymentIntentAttemptsRow[],
			ids: readonly string[],
		) => rows.filter((row) => ids.includes(row.id));

		const findingsFor = (
			rows: readonly PaymentIntentAttemptsRow[],
			ids: readonly string[],
		) =>
			checkInvariants({ paymentIntentAttempts: own(rows, ids) }, [
				attemptIntentParity,
			]);

		const parityFindings = async (...ids: string[]) =>
			findingsFor(await readAttemptIntentParity(db), ids);

		const allRows = async () => {
			const { findAll, findMany } = getAdapterOperations(db.adapter);
			return {
				intents: await findAll("payment_intents"),
				attempts: await findAll("payment_attempts"),
				progress: await findMany("payment_intent_progress", [], {
					limit: 1000,
					sortBy: { field: "payment_intent_id", direction: "asc" },
				}),
			};
		};

		const insertDrifted = async () => {
			const rows = pendingIntentRows(sentWithoutPrompt);
			const id = await insert(rows);
			const repair = () =>
				db.update(
					"payment_intents",
					{
						provider_metadata: JSON.stringify(
							promptStored(String(rows.attempt.provider_reference)),
						),
					},
					{ id: rows.intent.id },
				);
			return { id, repair };
		};

		it("finds nothing when the intent columns match its attempts, a held reference included", async () => {
			const pending = await insert(pendingIntentRows(promptStored));
			const held = pendingIntentRows(promptStored);
			const heldId = await insert({
				...held,
				intent: { ...held.intent, status: "SUCCEEDED", completed_at: CHECKED },
				attempt: {
					...held.attempt,
					status: "SUCCEEDED",
					provider_reference: null,
					raw: JSON.stringify({
						held_provider_reference: held.intent.provider_transaction_id,
					}),
				},
			});

			expect(await parityFindings(pending, heldId)).toEqual([]);
		});

		it("names the one intent whose provider_metadata differs from its attempt", async () => {
			const drifted = await insertDrifted();

			const findings = await parityFindings(drifted.id);

			expect(
				findings.map((finding) => [
					finding.evidence.paymentIntentId,
					finding.evidence.column,
				]),
			).toEqual([[drifted.id, "provider_metadata"]]);
			expect(findings[0]!.detail).toBe(
				`payment intent ${drifted.id} column provider_metadata differs from its payment attempts`,
			);
			const caseEnd = runCaseEndChecks("drifted case");
			await expect(caseEnd).rejects.toThrow(
				'Payment attempt parity failed after "drifted case":\n',
			);
			await expect(caseEnd).rejects.toThrow(
				`  - payment intent ${drifted.id} column provider_metadata differs from its payment attempts`,
			);
			await drifted.repair();
		});

		it("gives the same findings twice and changes no row", async () => {
			const drifted = await insertDrifted();
			const before = await allRows();

			const first = await parityFindings(drifted.id);
			const second = await parityFindings(drifted.id);

			expect(second).toEqual(first);
			expect(first).toHaveLength(1);
			expect(await allRows()).toEqual(before);
			await drifted.repair();
		});

		it("reads every intent and its attempts in pages, no query naming more than one page of intents", async () => {
			const inserted = [
				pendingIntentRows(promptStored),
				pendingIntentRows(promptStored),
				retriedIntentRows(),
				pendingIntentRows(promptStored),
				pendingIntentRows(promptStored),
			];
			const retried = inserted[2]!;
			const ids: string[] = [];
			for (const rows of inserted) ids.push(await insert(rows));
			const intentsPerQuery: number[] = [];
			const paramsPerQuery: number[] = [];
			const recording: ParityDatabase = {
				dialect: db.dialect,
				withConnection: (fn) =>
					db.withConnection((query) =>
						fn(async (sql, params) => {
							const result = await query(sql, params);
							intentsPerQuery.push(
								new Set(
									result.rows.map((row) =>
										String(row.payment_intent_id ?? row.id),
									),
								).size,
							);
							paramsPerQuery.push(params?.length ?? 0);
							return result;
						}),
					),
			};

			const rows = await readAttemptIntentParity(recording, { pageSize: 2 });

			expect(
				own(rows, ids).map((row) => [
					row.id,
					row.attempts.map((attempt) => attempt.id),
				]),
			).toEqual(
				inserted.map((entry) => [
					`pi_${String(entry.intent.id)}`,
					entry === retried
						? [
								`pat_${String(retried.attempt.id)}`,
								`pat_${String(retried.earlierAttempts[0]!.id)}`,
							]
						: [`pat_${String(entry.attempt.id)}`],
				]),
			);
			expect(findingsFor(rows, ids)).toEqual([]);
			expect(Math.max(...intentsPerQuery)).toBe(2);
			expect(Math.max(...paramsPerQuery)).toBe(2);
		});

		it("finds nothing when payments succeed on another connection between the reader's pages", async () => {
			const first = pendingIntentRows(promptStored);
			const second = pendingIntentRows(promptStored);
			const ids = [await insert(first), await insert(second)];
			const succeed = async (rows: Rows) => {
				await db.update(
					"payment_intents",
					{ status: "SUCCEEDED", completed_at: CHECKED },
					{ id: rows.intent.id },
				);
				await db.update(
					"payment_attempts",
					{ status: "SUCCEEDED" },
					{ id: rows.attempt.id },
				);
			};
			let written = false;
			const interleaved: ParityDatabase = {
				dialect: db.dialect,
				withConnection: (fn) =>
					db.withConnection((query) =>
						fn(async (sql, params) => {
							const result = await query(sql, params);
							if (
								!written &&
								result.rows.some((row) => row.id === first.intent.id)
							) {
								written = true;
								await succeed(first);
								await succeed(second);
							}
							return result;
						}),
					),
			};
			const statuses = (rows: readonly PaymentIntentAttemptsRow[]) =>
				own(rows, ids).map((row) => [
					row.status,
					row.attempts.map((attempt) => attempt.status),
				]);

			const rows = await readAttemptIntentParity(interleaved, {
				pageSize: 1,
			});

			expect(written).toBe(true);
			expect(statuses(rows)).toEqual([
				["PROCESSING", ["PENDING"]],
				["PROCESSING", ["PENDING"]],
			]);
			expect(findingsFor(rows, ids)).toEqual([]);
			expect(statuses(await readAttemptIntentParity(db))).toEqual([
				["SUCCEEDED", ["SUCCEEDED"]],
				["SUCCEEDED", ["SUCCEEDED"]],
			]);
		});
	},
);

describe.skipIf(integrationUnavailableReason() !== null)(
	"the end-of-case parity check on PostgreSQL 16",
	() => {
		let db: TestDatabase;

		beforeAll(async () => {
			db = await createTestDatabase();
		}, 240_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		const insertRow = (table: string, row: Record<string, unknown>) =>
			db.pool.query(
				`insert into "${table}" (${Object.keys(row)
					.map((column) => `"${column}"`)
					.join(", ")}) values (${Object.keys(row)
					.map((_, index) => `$${index + 1}`)
					.join(", ")})`,
				Object.values(row),
			);

		it("fails a case that leaves an intent drifted, naming the case, intent and column", async () => {
			const rows = pendingIntentRows(sentWithoutPrompt);
			await insertRow("customers", rows.customer);
			await insertRow("payment_intents", rows.intent);
			await insertRow("payment_attempts", rows.attempt);
			await insertRow("payment_intent_progress", rows.progress);

			await expect(runCaseEndChecks("drifted case")).rejects.toThrow(
				`Payment attempt parity failed after "drifted case":\n  - payment intent pi_${String(rows.intent.id)} column provider_metadata differs from its payment attempts`,
			);

			await db.pool.query(
				"update payment_intents set provider_metadata = $1 where id = $2",
				[
					JSON.stringify(promptStored(String(rows.attempt.provider_reference))),
					rows.intent.id,
				],
			);
			await expect(runCaseEndChecks("repaired case")).resolves.toBeUndefined();
		});
	},
);

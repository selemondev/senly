import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getAdapterOperations } from "@/core/db/hooks";
import { attemptIntentParity, checkInvariants } from "@/core/invariants";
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
			status: "PROCESSING",
			provider_transaction_id: checkoutRequestId,
			provider_metadata: JSON.stringify(metadata(checkoutRequestId)),
			status_checked_at: CHECKED,
		},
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

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"attemptIntentParity reads payment intents and attempts on %s",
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
			await db.insert("payment_attempts", rows.attempt);
			await db.insert("payment_intent_progress", rows.progress);
			return `pi_${String(rows.intent.id)}`;
		};

		const parityFindings = async () =>
			checkInvariants(
				{ paymentIntentAttempts: await readAttemptIntentParity(db.adapter) },
				[attemptIntentParity],
			);

		const allRows = async () => {
			const { findAll, findMany } = getAdapterOperations(db.adapter);
			return {
				intents: await findAll("payment_intents"),
				attempts: await findAll("payment_attempts"),
				progress: await findMany("payment_intent_progress", [], {
					limit: 100,
					sortBy: { field: "payment_intent_id", direction: "asc" },
				}),
			};
		};

		it("finds nothing when the intent columns match its attempts, a held reference included", async () => {
			await insert(pendingIntentRows(promptStored));
			const held = pendingIntentRows(promptStored);
			await insert({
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

			expect(await parityFindings()).toEqual([]);
		});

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

		it("names the one intent whose provider_metadata differs from its attempt", async () => {
			const drifted = await insertDrifted();

			const findings = await parityFindings();

			expect(
				findings.map((finding) => [
					finding.evidence.paymentIntentId,
					finding.evidence.column,
				]),
			).toEqual([[drifted.id, "provider_metadata"]]);
			expect(findings[0]!.detail).toBe(
				`payment intent ${drifted.id} column provider_metadata differs from its payment attempts`,
			);
			await expect(runCaseEndChecks("drifted case")).rejects.toThrow(
				`Payment attempt parity failed after "drifted case":\n  - payment intent ${drifted.id} column provider_metadata differs from its payment attempts`,
			);
			await drifted.repair();
		});

		it("gives the same findings twice and changes no row", async () => {
			const drifted = await insertDrifted();
			const before = await allRows();

			const first = await parityFindings();
			const second = await parityFindings();

			expect(second).toEqual(first);
			expect(first).toHaveLength(1);
			expect(await allRows()).toEqual(before);
			await drifted.repair();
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

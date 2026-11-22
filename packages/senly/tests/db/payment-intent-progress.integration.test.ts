import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runWithTransaction } from "@/core/context/transaction";
import type { PaymentAttemptInsert } from "@/core/types/context";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	refusalOf,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

const NEW_TABLES = ["payment_intent_progress"];

const attemptInsert = (
	intentId: string,
	fields: Partial<PaymentAttemptInsert> = {},
): PaymentAttemptInsert => ({
	payment_intent_id: `pi_${intentId}`,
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
	asset_amount: 150_000n,
	...fields,
});

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"payment_intent_progress on %s",
	(engine) => {
		let db: MigratedDatabase;
		let upgradedTables: Set<string>;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout(NEW_TABLES), {
				caseInvariants: false,
			});
			const upgrade = await db.plan();
			upgradedTables = new Set(
				upgrade.statements
					.filter((entry) => entry.kind !== "registry")
					.map((entry) => entry.table),
			);
			await db.apply(upgrade);
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		const createIntent = async ({ succeeded = false } = {}) => {
			const customerId = uuidv7();
			const intentId = uuidv7();
			await db.insert("customers", {
				id: customerId,
				first_name: "Amina",
				email: `${customerId}@example.com`,
			});
			await db.insert("payment_intents", {
				id: intentId,
				customer_id: customerId,
				amount: 150_000,
				phone_number: "254708374149",
				payment_provider: "DARAJA",
				...(succeeded
					? {
							status: "SUCCEEDED",
							completed_at: new Date("2026-11-20T09:00:00.000Z"),
						}
					: {}),
			});
			return intentId;
		};

		it("adds only payment_intent_progress, and a second migrate run plans nothing", async () => {
			expect(upgradedTables).toEqual(new Set(NEW_TABLES));
			const second = await db.plan();
			expect(second.refusals).toEqual([]);
			expect(second.statements.map((entry) => entry.sql)).toEqual([]);
		});

		it("points latest_attempt_id at every new attempt", async () => {
			const intentId = await createIntent();
			const first = await db.internal.createPaymentAttempt(
				attemptInsert(intentId, { status: "FAILED" }),
			);
			expect(
				await db.internal.findPaymentIntentProgress(`pi_${intentId}`),
			).toMatchObject({ latest_attempt_id: first.id, amount_received: 0 });
			const second = await db.internal.createPaymentAttempt(
				attemptInsert(intentId),
			);
			expect(
				await db.internal.findPaymentIntentProgress(`pi_${intentId}`),
			).toMatchObject({ latest_attempt_id: second.id, amount_received: 0 });
		});

		it("rolls back the progress row with the attempt that wrote it", async () => {
			const intentId = await createIntent();
			const kept = await db.internal.createPaymentAttempt(
				attemptInsert(intentId, { status: "FAILED" }),
			);
			const rolledBack = new Error("roll back");
			await expect(
				runWithTransaction(db.adapter, async () => {
					await db.internal.createPaymentAttempt(attemptInsert(intentId));
					throw rolledBack;
				}),
			).rejects.toBe(rolledBack);
			expect(
				(await db.internal.listPaymentAttemptsForIntent(`pi_${intentId}`)).map(
					(attempt) => attempt.id,
				),
			).toEqual([kept.id]);
			expect(
				(await db.internal.findPaymentIntentProgress(`pi_${intentId}`))
					?.latest_attempt_id,
			).toBe(kept.id);
		});

		it("adds each received amount to progress for a SUCCEEDED intent and leaves the intent row unchanged", async () => {
			const intentId = await createIntent({ succeeded: true });
			const paid = await db.internal.createPaymentAttempt(
				attemptInsert(intentId, { status: "SUCCEEDED" }),
			);
			const intentBefore = await db.select("payment_intents", { id: intentId });

			expect(
				await db.internal.upsertPaymentIntentProgress(`pi_${intentId}`, {
					amount_received_delta: 300_000,
				}),
			).toMatchObject({ latest_attempt_id: paid.id, amount_received: 300_000 });
			const late = await db.internal.createPaymentAttempt(
				attemptInsert(intentId, { status: "SUCCEEDED_LATE" }),
			);
			expect(
				await db.internal.upsertPaymentIntentProgress(`pi_${intentId}`, {
					amount_received_delta: 50_000,
				}),
			).toMatchObject({ latest_attempt_id: late.id, amount_received: 350_000 });
			expect(
				await db.internal.findPaymentIntentProgress(`pi_${intentId}`),
			).toMatchObject({ latest_attempt_id: late.id, amount_received: 350_000 });
			expect(await db.select("payment_intents", { id: intentId })).toEqual(
				intentBefore,
			);
		});

		it("still freezes a SUCCEEDED intent's amount after the migration", async () => {
			const intentId = await createIntent({ succeeded: true });
			expect(
				await refusalOf(
					db.update("payment_intents", { amount: 1 }, { id: intentId }),
				),
			).toEqual({
				kind: "guard",
				text: expect.stringContaining("payment_intents"),
			});
		});

		it("keeps one progress row holding every amount when five writers create it at once", async () => {
			const intentId = await createIntent();
			const written = await Promise.all(
				[100, 200, 300, 400, 500].map((amount) =>
					db.internal.upsertPaymentIntentProgress(`pi_${intentId}`, {
						amount_received_delta: amount,
					}),
				),
			);
			expect(
				Math.max(...written.map((progress) => progress.amount_received)),
			).toBe(1500);
			const rows = await db.select("payment_intent_progress", {
				payment_intent_id: intentId,
			});
			expect(rows.map((row) => Number(row.amount_received))).toEqual([1500]);
		});

		it("refuses an amount_received below zero and keeps the stored amount", async () => {
			const intentId = await createIntent();
			await db.internal.upsertPaymentIntentProgress(`pi_${intentId}`, {
				amount_received_delta: 100,
			});
			expect(
				await refusalOf(
					db.internal.upsertPaymentIntentProgress(`pi_${intentId}`, {
						amount_received_delta: -101,
					}),
				),
			).toMatchObject({
				kind: "check",
				text: expect.stringContaining(
					"payment_intent_progress_amount_received_check",
				),
			});
			expect(
				await db.internal.findPaymentIntentProgress(`pi_${intentId}`),
			).toMatchObject({ amount_received: 100 });
		});
	},
);

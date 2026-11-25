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

const waitUntil = async (condition: () => Promise<boolean>) => {
	const deadline = Date.now() + 4_000;
	while (!(await condition())) {
		if (Date.now() > deadline) throw new Error("condition never held");
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
};

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"a payment intent's latest attempt and received amount on %s",
	(engine) => {
		let db: MigratedDatabase;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout([]));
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
				currency: "KES",
				id: intentId,
				customer_id: customerId,
				amount: 150_000,
				phone_number: "254708374149",
				payment_provider: "DARAJA",
			});
			if (succeeded) {
				await db.update(
					"payment_intents",
					{
						status: "SUCCEEDED",
						completed_at: new Date("2026-11-20T09:00:00.000Z"),
					},
					{ id: intentId },
				);
			}
			return intentId;
		};

		const receivedAmount = async (intentId: string) =>
			Number(
				(await db.select("payment_intents", { id: intentId }))[0]
					?.amount_received,
			);

		it("points latest_attempt_id at every new attempt", async () => {
			const intentId = await createIntent();
			expect(
				await db.internal.findPaymentIntentLatestAttemptId(`pi_${intentId}`),
			).toBeNull();
			const first = await db.internal.createPaymentAttempt(
				attemptInsert(intentId, { status: "FAILED" }),
			);
			expect(
				await db.internal.findPaymentIntentLatestAttemptId(`pi_${intentId}`),
			).toBe(first.id);
			const second = await db.internal.createPaymentAttempt(
				attemptInsert(intentId),
			);
			expect(
				await db.internal.findPaymentIntentLatestAttemptId(`pi_${intentId}`),
			).toBe(second.id);
			expect(await receivedAmount(intentId)).toBe(0);
		});

		it("rolls back latest_attempt_id with the attempt that wrote it", async () => {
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
				await db.internal.findPaymentIntentLatestAttemptId(`pi_${intentId}`),
			).toBe(kept.id);
		});

		it("adds each received amount to a SUCCEEDED intent and still freezes its amount", async () => {
			const intentId = await createIntent({ succeeded: true });
			const paid = await db.internal.createPaymentAttempt(
				attemptInsert(intentId, { status: "SUCCEEDED" }),
			);
			expect(
				await db.internal.addPaymentIntentAmountReceived(
					`pi_${intentId}`,
					300_000,
				),
			).toBe(300_000);
			const late = await db.internal.createPaymentAttempt(
				attemptInsert(intentId, { status: "SUCCEEDED_LATE" }),
			);
			expect(
				await db.internal.addPaymentIntentAmountReceived(
					`pi_${intentId}`,
					50_000,
				),
			).toBe(350_000);
			expect(paid.id).not.toBe(late.id);
			expect(
				await db.internal.findPaymentIntentLatestAttemptId(`pi_${intentId}`),
			).toBe(late.id);
			expect(await receivedAmount(intentId)).toBe(350_000);
			expect(
				await refusalOf(
					db.update("payment_intents", { amount: 1 }, { id: intentId }),
				),
			).toEqual({
				kind: "guard",
				text: expect.stringContaining("payment_intents"),
			});
		});

		it("keeps both of two concurrent receipts, the second waiting for the first", async () => {
			const intentId = await createIntent();
			const firstAdded = Promise.withResolvers<void>();
			const releaseFirst = Promise.withResolvers<void>();
			const first = runWithTransaction(db.adapter, async () => {
				const received = await db.internal.addPaymentIntentAmountReceived(
					`pi_${intentId}`,
					100_000,
				);
				firstAdded.resolve();
				await releaseFirst.promise;
				return received;
			});
			await firstAdded.promise;
			const waitsBefore = await db.lockWaits();
			const second = runWithTransaction(db.adapter, () =>
				db.internal.addPaymentIntentAmountReceived(`pi_${intentId}`, 250_000),
			);
			await waitUntil(async () => (await db.lockWaits()) > waitsBefore);
			releaseFirst.resolve();
			expect(await Promise.all([first, second])).toEqual([100_000, 350_000]);
			expect(await receivedAmount(intentId)).toBe(350_000);
		});

		it("refuses a received amount below zero and keeps the stored amount", async () => {
			const intentId = await createIntent();
			await db.internal.addPaymentIntentAmountReceived(`pi_${intentId}`, 100);
			expect(
				await refusalOf(
					db.internal.addPaymentIntentAmountReceived(`pi_${intentId}`, -101),
				),
			).toMatchObject({
				kind: "check",
				text: expect.stringContaining("payment_intent_amount_received_check"),
			});
			expect(await receivedAmount(intentId)).toBe(100);
		});
	},
);

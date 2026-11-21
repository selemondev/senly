import { SenlyError } from "@senly/errors";

import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { addPrefix } from "@/core/db/utils";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import type {
	InternalAdapter,
	PaymentIntentProgressRecord,
} from "@/core/types/context";
import type { DbPaymentIntentProgress } from "@/core/types/db/schema/db";

type PaymentIntentProgressMethodKeys =
	| "findPaymentIntentProgress"
	| "upsertPaymentIntentProgress";

const paymentIntentProgressRecord = (
	row: DbPaymentIntentProgress,
): PaymentIntentProgressRecord => ({
	payment_intent_id: addPrefix("payment_intents", row.payment_intent_id),
	latest_attempt_id:
		row.latest_attempt_id === null
			? null
			: addPrefix("payment_attempts", row.latest_attempt_id),
	amount_received: row.amount_received,
	updated_at: row.updated_at,
});

export const createPaymentIntentProgressMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, PaymentIntentProgressMethodKeys> => {
	const { adapter, create, findOne, increment, update } = ctx;

	return {
		findPaymentIntentProgress: async (paymentIntentId) => {
			const row = await findOne("payment_intent_progress", [
				{ field: "payment_intent_id", value: paymentIntentId },
			]);
			return row ? paymentIntentProgressRecord(row) : null;
		},

		upsertPaymentIntentProgress: async (paymentIntentId, change, options) =>
			runWithTransaction(
				adapter,
				async () => {
					const where = [
						{ field: "payment_intent_id", value: paymentIntentId },
					];
					const { amount_received_delta: delta, ...touched } = change;
					const values = { ...touched, updated_at: realClock.now() };
					const write = async () => {
						if (
							delta !== undefined &&
							(await increment(
								"payment_intent_progress",
								where,
								"amount_received",
								delta,
							)) === null
						) {
							return null;
						}
						return update("payment_intent_progress", where, values);
					};
					if (!options?.insertFirst) {
						const updated = await write();
						if (updated) return paymentIntentProgressRecord(updated);
					}
					try {
						const created = await runWithTransaction(
							adapter,
							() =>
								create("payment_intent_progress", {
									payment_intent_id: paymentIntentId,
									...values,
								}),
							{ nested: "savepoint", requireTransaction: true },
						);
						if (delta === undefined) {
							return paymentIntentProgressRecord(created);
						}
					} catch (error) {
						if (!isUniqueConstraintViolation(error)) throw error;
					}
					const written = await write();
					if (!written) {
						throw new SenlyError(
							`payment_intent_progress has no row for ${paymentIntentId} after inserting it; check that nothing deletes payment_intent_progress rows.`,
						);
					}
					return paymentIntentProgressRecord(written);
				},
				{ requireTransaction: true },
			),
	};
};

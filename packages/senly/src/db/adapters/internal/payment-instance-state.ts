import { SenlyError } from "@senly/errors";
import {
	stampPaymentInstanceMode,
	stateOfPaymentInstanceMode,
	transitionPaymentInstanceMode,
} from "@senly/machines";

import { runWithTransaction } from "@/core/context";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import type {
	InternalAdapter,
	PaymentInstanceStateRecord,
} from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type { DbPaymentInstanceState } from "@/core/types/db/schema/db";

type PaymentInstanceStateMethodKeys =
	| "findPaymentInstanceState"
	| "stampPaymentInstanceMode"
	| "holdsPaymentsOffTestClock"
	| "holdsProviderRecords";

const SINGLETON: Where[] = [{ field: "singleton", value: true }];

const paymentInstanceStateRecord = (
	row: DbPaymentInstanceState,
): PaymentInstanceStateRecord => ({ mode: row.mode, set_at: row.set_at });

export const createPaymentInstanceStateMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, PaymentInstanceStateMethodKeys> => {
	const { adapter, create, findAll, findMany, findOne } = ctx;

	const hasRow = async (
		model: "payment_attempts" | "payment_receipts" | "provider_callbacks",
		where: Where[],
	) => (await findMany(model, where, { limit: 1, select: ["id"] })).length > 0;

	return {
		findPaymentInstanceState: async () => {
			const row = await findOne("payment_instance_state", SINGLETON);
			return row ? paymentInstanceStateRecord(row) : null;
		},

		stampPaymentInstanceMode: async (mode) =>
			runWithTransaction(adapter, async () => {
				transitionPaymentInstanceMode(
					stateOfPaymentInstanceMode(null),
					stampPaymentInstanceMode(mode),
				);
				try {
					await runWithTransaction(
						adapter,
						() => create("payment_instance_state", { singleton: true, mode }),
						{ nested: "savepoint" },
					);
				} catch (error) {
					if (!isUniqueConstraintViolation(error)) throw error;
				}
				const stored = await findOne("payment_instance_state", SINGLETON);
				if (!stored) {
					throw new SenlyError(
						"payment_instance_state has no row after inserting it; check that nothing deletes the payment_instance_state row.",
					);
				}
				return paymentInstanceStateRecord(stored);
			}),

		holdsPaymentsOffTestClock: async () => {
			const testClockIntentIds = (
				await findAll("payment_intents", [
					{ field: "test_clock_id", value: null, operator: "ne" },
				])
			).map((intent) => intent.id);
			const offTestClock: Where[] =
				testClockIntentIds.length === 0
					? []
					: [
							{
								field: "payment_intent_id",
								value: testClockIntentIds,
								operator: "not_in",
							},
						];
			const realReceipt: Where = { field: "simulated", value: false };
			return (
				(await hasRow("payment_attempts", offTestClock)) ||
				(await hasRow("payment_receipts", [
					realReceipt,
					{ field: "payment_intent_id", value: null },
				])) ||
				(await hasRow("payment_receipts", [realReceipt, ...offTestClock]))
			);
		},

		holdsProviderRecords: async (provider) =>
			(await hasRow("payment_attempts", [
				{ field: "provider", value: provider },
			])) ||
			(await hasRow("payment_receipts", [
				{ field: "payment_provider", value: provider },
			])) ||
			(await hasRow("provider_callbacks", [
				{ field: "provider", value: provider },
			])),
	};
};

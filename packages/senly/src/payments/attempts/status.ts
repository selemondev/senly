import { ApiError } from "@senly/errors";
import type { PaymentAttemptEvent } from "@senly/machines/payment_attempt/payment_attempt.machine";
import { transitionPaymentAttempt } from "@senly/machines/payment_attempt/payment_attempt.transition.machine";

import { runWithTransaction } from "@/core/context";
import type {
	InternalAdapter,
	PaymentAttemptRecord,
	PaymentAttemptStatusChange,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";

export const movePaymentAttempt = async (
	stores: { adapter: DBAdapter; internalAdapter: InternalAdapter },
	attempt: Pick<PaymentAttemptRecord, "id" | "status">,
	event: PaymentAttemptEvent,
	change: Omit<PaymentAttemptStatusChange, "status"> = {},
): Promise<PaymentAttemptRecord> =>
	await runWithTransaction(
		stores.adapter,
		async () => {
			const status = transitionPaymentAttempt(attempt.status, event);
			const moved =
				await stores.internalAdapter.updatePaymentAttemptStatusIfCurrent(
					attempt.id,
					[attempt.status],
					{ ...change, status },
				);
			if (!moved) {
				throw new ApiError(
					`Payment attempt '${attempt.id}' left ${attempt.status} status concurrently and was not moved to ${status}; read it again before sending '${event.type}'.`,
					"INVALID_STATUS_TRANSITION",
					409,
				);
			}
			return moved;
		},
		{ requireTransaction: true },
	);
